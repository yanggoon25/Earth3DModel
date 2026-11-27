'use strict';
const el = id => document.getElementById(id);
const columns = 360, rows = 181, earthRadius = 6371000;

// 07강 30~36쪽: 높이 필드를 위도와 경도로 감싼 뒤 이웃 정점을 삼각형으로 잇는다.
function makeGrid() {
  const directions = [], heights = [], indices = [];
  function elevation(row, col) { return elevationRows[row][col]; }
  for (let row = 0; row < rows; row++) {
    const lat = radians(row - 90);
    const sourceRow = Math.max(0, row - 1);
    let poleSum = 0;
    for (let col = 0; col < columns; col++) poleSum += elevation(sourceRow, col);
    for (let col = 0; col < columns; col++) {
      const lon = radians(col);
      directions.push(Math.cos(lat)*Math.sin(lon), Math.sin(lat), Math.cos(lat)*Math.cos(lon));
      heights.push(row === 0 || row === 180 ? poleSum / columns : elevation(sourceRow, col));
      if (row === 180) continue;
      const a = row*columns + col, b = row*columns + (col+1)%columns;
      if (row > 0) indices.push(a,b,a+columns);
      if (row < 179) indices.push(b,b+columns,a+columns);
    }
  }
  return {directions, heights:new Float32Array(heights), indices:new Uint16Array(indices)};
}

// 08강 22, 38~41쪽: 변위된 삼각형의 외적으로 법선을 구하고 이웃 면끼리 평균낸다.
function buildSurface(grid, exaggeration) {
  const {directions, heights, indices} = grid;
  const positions = new Float32Array(directions.length), normals = new Float32Array(directions.length);
  for (let i=0; i<heights.length; i++) {
    const radius = 1 + exaggeration*heights[i]/earthRadius;
    for (let k=0; k<3; k++) positions[3*i+k] = radius*directions[3*i+k];
  }
  // 면 법선을 면적에 비례해 합산하므로 지형 배율을 바꾸면 경사면 조명도 바뀐다.
  for (let t=0; t<indices.length; t+=3) {
    const a=3*indices[t], b=3*indices[t+1], c=3*indices[t+2];
    const ux=positions[b]-positions[a], uy=positions[b+1]-positions[a+1], uz=positions[b+2]-positions[a+2];
    const vx=positions[c]-positions[a], vy=positions[c+1]-positions[a+1], vz=positions[c+2]-positions[a+2];
    const x=uy*vz-uz*vy, y=uz*vx-ux*vz, z=ux*vy-uy*vx;
    for (const index of [a,b,c]) { normals[index]+=x; normals[index+1]+=y; normals[index+2]+=z; }
  }
  for (let col=0; col<columns; col++) {
    normals.set([0,-1,0],3*col);
    normals.set([0,1,0],3*((rows-1)*columns+col));
  }
  return {positions,normals};
}

// 한 칸씩 양쪽에 복사해 경도 359도와 0도 사이에서도 선형 보간한다.
function bindBumpMap(gl, program, heights) {
  const width = columns + 2;
  const pixels = new Uint8Array(width * rows * 3);
  for (let row = 0; row < rows; row++) {
    for (let x = 0; x < width; x++) {
      const col = (x - 1 + columns) % columns;
      const i = row * columns + col;
      const west = row * columns + (col + columns - 1) % columns;
      const south = Math.max(0, row - 1) * columns + col;
      const pixel = 3 * (row * width + x);
      // 한 칸 전의 높이와 비교한다. 극점에서는 동서 방향이 정해지지 않는다.
      let dx = 0, dy = 0;
      if (row > 0 && row < rows - 1) {
        const eastDistance = 111195 * Math.cos(radians(row - 90));
        dx = (heights[i] - heights[west]) / eastDistance;
        dy = (heights[i] - heights[south]) / 111195;
      }
      // 경사가 0이면 128. 두 채널에 음수와 양수 경사를 함께 담는다.
      pixels[pixel] = Math.max(0, Math.min(255, Math.round(128 + 1024 * dx)));
      pixels[pixel + 1] = Math.max(0, Math.min(255, Math.round(128 + 1024 * dy)));

    }
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, width, rows, 0,
                gl.RGB, gl.UNSIGNED_BYTE, pixels);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, 'bumpMap'), 0);
}

function start() {
  const canvas = el('globe'), gl = canvas.getContext('webgl',{alpha:false,antialias:true});
  if (!gl) throw new Error('WebGL을 사용할 수 없습니다. 브라우저의 그래픽 가속 설정을 확인하세요.');
  const program = initShaders(gl, 'vertex-shader', 'fragment-shader');
  if (program === -1) throw Error('셰이더 초기화에 실패했습니다.');
  gl.useProgram(program);
  const grid=makeGrid();
  bindBumpMap(gl, program, grid.heights);
  function attribute(name,size) {
    const buffer=gl.createBuffer(), loc=gl.getAttribLocation(program,name);
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer); gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc,size,gl.FLOAT,false,0,0);
    return buffer;
  }
  const positions=attribute('position',3), normals=attribute('normal',3);
  attribute('height',1); gl.bufferData(gl.ARRAY_BUFFER,grid.heights,gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,grid.indices,gl.STATIC_DRAW);
  const surface = buildSurface(grid, 40);
  gl.bindBuffer(gl.ARRAY_BUFFER, positions);
  gl.bufferData(gl.ARRAY_BUFFER, surface.positions, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, normals);
  gl.bufferData(gl.ARRAY_BUFFER, surface.normals, gl.STATIC_DRAW);

  const modelViewLocation = gl.getUniformLocation(program, 'modelView');
  const projection = ortho(-1.15, 1.15, -1.15, 1.15, -2, 2);
  gl.uniformMatrix4fv(gl.getUniformLocation(program, 'projection'), false, flatten(projection));
  const sunlight = gl.getUniformLocation(program, 'sunlight');
  const sun = el('sun');
  function updateSun() {
    const angle = radians(Number(sun.value));
    const elevation = radians(17.35);
    gl.uniform3f(sunlight, Math.cos(elevation) * Math.sin(angle),
                 Math.sin(elevation), Math.cos(elevation) * Math.cos(angle));
  }
  sun.addEventListener('input', updateSun);
  updateSun();
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.clearColor(1, 1, 1, 1);

  let speed = 1;
  let rotation = 95;
  let previousTime = performance.now();
  const button = el('speed');
  button.addEventListener('click', () => {
    if (speed === 1) {
      speed = 3;
      button.textContent = '기본 속도로';
    } else {
      speed = 1;
      button.textContent = '자전 3배속';
    }
  });
  function frame(now) {
    rotation -= Math.max(0, now - previousTime) / 1000 * 4.9 * speed;
    previousTime = now;
    const modelView = mult(rotateX(-20), rotateY(rotation));
    gl.uniformMatrix4fv(modelViewLocation, false, flatten(modelView));
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, grid.indices.length, gl.UNSIGNED_SHORT, 0);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
try { start(); } catch (error) { document.body.textContent = error.message; }
