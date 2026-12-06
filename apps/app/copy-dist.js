const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, 'dist');
if (fs.existsSync(src)) {
  const rootDist = path.resolve(__dirname, '../../dist');
  fs.rmSync(rootDist, { recursive: true, force: true });
  fs.cpSync(src, rootDist, { recursive: true });
  console.log('Synced dist to:', rootDist);
}
