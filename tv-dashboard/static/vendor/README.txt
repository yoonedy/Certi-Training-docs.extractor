three.js r160 (MIT License, Copyright 2010-2023 Three.js Authors) - bundled so the TV works without internet.
three.module.js (minified build), RoundedBoxGeometry.js and RoomEnvironment.js (from three/examples/jsm).
Used only by car3d.js (the 3D car on the map page).

car3d.bundle.js (static 폴더) = car3d.js + 이 폴더의 three.js를 한 파일로 묶은 것.
TV(삼성) 브라우저처럼 옛 브라우저는 importmap / module 스크립트를 못 읽어서 묶음 파일을 씀.
car3d.js를 고치면 static 폴더에서 다시 묶기 (esbuild 필요):
  npx esbuild car3d.js --bundle --format=iife --target=chrome56 --minify --alias:three=./vendor/three.module.js --outfile=car3d.bundle.js
TV에서 3D가 되는지 점검: http://192.168.50.10:8080/check3d.html
