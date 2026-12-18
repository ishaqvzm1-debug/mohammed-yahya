import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createAsphaltTextures, createCorrugatedTexture, createGravelTexture } from './proceduralTextures';
import { PARKING_BAYS, SIDEWALK_ISLANDS, WORLD_COLLIDERS } from '../sim/worldData';
import type { TimeOfDay, Weather } from '../sim/types';
import { getTrafficSignalState, TRAFFIC_SIGNAL_INTERSECTIONS } from '../sim/trafficAI';

export interface BayVisualHandle {
  id: string;
  frameMat: THREE.MeshStandardMaterial;
}

export interface WorldBuildResult {
  collidableMeshes: THREE.Object3D[];
  bayVisuals: Map<string, BayVisualHandle>;
  updateTrafficSignals: (timeSeconds: number) => void;
  updateEnvironment: (timeOfDay: TimeOfDay, weather: Weather) => void;
  updateClouds: (dt: number) => void;
  updateShadowTarget: (x: number, z: number) => void;
  dispose: () => void;
}

function scaleBoxGeometryUVs(
  geometry: THREE.BufferGeometry,
  width: number,
  height: number,
  depth: number,
  tileSize: number,
): void {
  const uv = geometry.getAttribute('uv');
  const normal = geometry.getAttribute('normal');
  if (!uv || !normal) return;

  for (let i = 0; i < uv.count; i++) {
    const nx = Math.abs(normal.getX(i));
    const ny = Math.abs(normal.getY(i));
    const uScale = ny > 0.5 ? width / tileSize : nx > 0.5 ? depth / tileSize : width / tileSize;
    const vScale = ny > 0.5 ? depth / tileSize : height / tileSize;
    uv.setXY(i, uv.getX(i) * uScale, uv.getY(i) * vScale);
  }
  uv.needsUpdate = true;
}

function scalePlaneGeometryUVs(geometry: THREE.BufferGeometry, width: number, depth: number, tileSize: number): void {
  const uv = geometry.getAttribute('uv');
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * (width / tileSize), uv.getY(i) * (depth / tileSize));
  }
  uv.needsUpdate = true;
}

export function buildSimulationWorld(
  scene: THREE.Scene,
  maxAniso: number,
  isSoftwareGl: boolean,
): WorldBuildResult {
  const collidableMeshes: THREE.Object3D[] = [];
  const bayVisuals = new Map<string, BayVisualHandle>();
  const textureAnisotropy = Math.min(maxAniso, 8);
  const textureLoader = new THREE.TextureLoader();
  const loadedTextures: THREE.Texture[] = [];
  let disposed = false;
  const loadMaterialTexture = (
    url: string,
    material: THREE.MeshStandardMaterial,
    slot: 'map' | 'normalMap' | 'roughnessMap',
    isColorMap = false,
    resetTintOnLoad = true,
  ) => {
    textureLoader.load(
      url,
      (texture) => {
        if (disposed) {
          texture.dispose();
          return;
        }
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.set(1, 1);
        texture.anisotropy = textureAnisotropy;
        if (isColorMap) {
          texture.colorSpace = THREE.SRGBColorSpace;
          if (resetTintOnLoad) material.color.setHex(0xffffff);
        }
        if (slot === 'map') material.map = texture;
        else if (slot === 'normalMap') material.normalMap = texture;
        else material.roughnessMap = texture;
        material.needsUpdate = true;
        loadedTextures.push(texture);
      },
      undefined,
      (error) => {
        console.error(`Failed to load ${url}; retaining the material fallback.`, error);
      },
    );
  };
  const signalMaterials = {
    ns: {
      red: new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 2.2 }),
      amber: new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.08 }),
      green: new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.08 }),
    },
    ew: {
      red: new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 2.2 }),
      amber: new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.08 }),
      green: new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.08 }),
    },
  };

  // 1. Bright Tropical Sky Dome + Horizon-Matched Fog
  const fogColor = new THREE.Color(0xe6f1f5);
  scene.background = fogColor;
  scene.fog = new THREE.FogExp2(0xe6f1f5, 0.0008);

  const skyGeo = new THREE.SphereGeometry(620, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x247ee7) },
      uMid: { value: new THREE.Color(0x78c5f4) },
      uHorizon: { value: new THREE.Color(0xfff1d5) },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      varying vec3 vWorldPos;
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      void main() {
        float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.24, h));
        col = mix(col, uTop, smoothstep(0.24, 0.72, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  // Soft procedural cloud sprites
  const cloudCanvas = document.createElement('canvas');
  cloudCanvas.width = 256;
  cloudCanvas.height = 256;
  const cloudContext = cloudCanvas.getContext('2d');
  if (cloudContext) {
    const cloudGradient = cloudContext.createRadialGradient(128, 128, 8, 128, 128, 128);
    cloudGradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
    cloudGradient.addColorStop(0.35, 'rgba(255, 255, 255, 0.92)');
    cloudGradient.addColorStop(0.68, 'rgba(255, 255, 255, 0.45)');
    cloudGradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    cloudContext.fillStyle = cloudGradient;
    cloudContext.fillRect(0, 0, 256, 256);
  }
  const cloudTexture = new THREE.CanvasTexture(cloudCanvas);
  cloudTexture.colorSpace = THREE.SRGBColorSpace;

  const cloudSprites: THREE.Sprite[] = [];
  const cloudSpeeds: number[] = [];
  let cloudSeed = 0x2f6c9a;
  const nextCloudRandom = () => {
    cloudSeed = (cloudSeed * 1664525 + 1013904223) >>> 0;
    return cloudSeed / 0xffffffff;
  };
  for (let i = 0; i < 22; i++) {
    const cloudMaterial = new THREE.SpriteMaterial({
      map: cloudTexture,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      fog: true,
    });
    const cloud = new THREE.Sprite(cloudMaterial);
    cloud.position.set(
      (nextCloudRandom() - 0.5) * 820,
      105 + nextCloudRandom() * 38,
      (nextCloudRandom() - 0.5) * 820,
    );
    const cloudWidth = 58 + nextCloudRandom() * 72;
    cloud.scale.set(cloudWidth, cloudWidth * (0.42 + nextCloudRandom() * 0.2), 1);
    cloud.renderOrder = -2;
    cloudSprites.push(cloud);
    cloudSpeeds.push(0.55 + nextCloudRandom() * 0.75);
    scene.add(cloud);
  }

  // 2. Warm/Cool Lighting Rig (<= 1 Shadow Caster)
  const hemi = new THREE.HemisphereLight(0x90cfff, 0x5e5a4e, 1.75);
  hemi.position.set(0, 120, 0);
  scene.add(hemi);

  const sunKey = new THREE.DirectionalLight(0xfff4dc, 3.1);
  sunKey.position.set(95, 72, -105);
  sunKey.target.position.set(0, 0, 0);
  scene.add(sunKey.target);
  if (!isSoftwareGl) {
    sunKey.castShadow = true;
    sunKey.shadow.mapSize.set(2048, 2048);
    sunKey.shadow.camera.near = 10;
    sunKey.shadow.camera.far = 360;
    sunKey.shadow.camera.left = -140;
    sunKey.shadow.camera.right = 140;
    sunKey.shadow.camera.top = 140;
    sunKey.shadow.camera.bottom = -140;
    sunKey.shadow.bias = -0.0005;
    sunKey.shadow.normalBias = 0.02;
  } else {
    sunKey.shadow.mapSize.set(1024, 1024);
  }
  scene.add(sunKey);

  const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.72);
  rimLight.position.set(-100, 45, 110);
  scene.add(rimLight);

  // Warm depot bay glow + cyan apron highlight (within 4-pointlight cap)
  const depotGlow = new THREE.PointLight(0xffa94d, 26, 36, 1.4);
  depotGlow.position.set(-37, 5.2, -12);
  scene.add(depotGlow);

  const apronGlow = new THREE.PointLight(0x7dd3fc, 10, 28, 1.6);
  apronGlow.position.set(-20, 4.5, -6);
  scene.add(apronGlow);

  // 3. Expanded 480m Terrain, Harbor Water & Asphalt Network
  const baseTerrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.05,
  });
  const grassCanvas = document.createElement('canvas');
  grassCanvas.width = 256;
  grassCanvas.height = 256;
  const grassContext = grassCanvas.getContext('2d')!;
  grassContext.fillStyle = '#527c43';
  grassContext.fillRect(0, 0, 256, 256);
  let grassSeed = 7891;
  const grassRandom = () => {
    grassSeed = (grassSeed * 16807) % 2147483647;
    return (grassSeed - 1) / 2147483646;
  };
  for (let i = 0; i < 3600; i++) {
    const x = grassRandom() * 256;
    const y = grassRandom() * 256;
    const light = grassRandom() > 0.5;
    grassContext.strokeStyle = light ? 'rgba(170, 190, 105, 0.28)' : 'rgba(25, 62, 33, 0.3)';
    grassContext.lineWidth = 0.6 + grassRandom() * 1.2;
    grassContext.beginPath();
    grassContext.moveTo(x, y);
    grassContext.lineTo(x + (grassRandom() - 0.5) * 2, y - 2 - grassRandom() * 4);
    grassContext.stroke();
  }
  const grassTexture = new THREE.CanvasTexture(grassCanvas);
  grassTexture.colorSpace = THREE.SRGBColorSpace;
  grassTexture.wrapS = grassTexture.wrapT = THREE.RepeatWrapping;
  grassTexture.repeat.set(200, 200);
  grassTexture.anisotropy = maxAniso;
  baseTerrainMat.map = grassTexture;
  const baseTerrain = new THREE.Mesh(new THREE.PlaneGeometry(1100, 1100), baseTerrainMat);
  baseTerrain.rotation.x = -Math.PI / 2;
  baseTerrain.position.y = 0;
  baseTerrain.receiveShadow = true;
  scene.add(baseTerrain);

  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x162638,
    roughness: 0.14,
    metalness: 0.72,
  });
  const waterPlane = new THREE.Mesh(new THREE.RingGeometry(275, 580, 48), waterMat);
  waterPlane.rotation.x = -Math.PI / 2;
  waterPlane.position.y = 0.01;
  scene.add(waterPlane);

  const { map: asphaltMap, roughnessMap: asphaltRough } = createAsphaltTextures(maxAniso);
  asphaltMap.repeat.set(1, 1);
  asphaltRough.repeat.set(1, 1);
  asphaltMap.anisotropy = textureAnisotropy;
  asphaltRough.anisotropy = textureAnisotropy;
  const asphaltMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: asphaltMap,
    roughnessMap: asphaltRough,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.14,
  });
  loadMaterialTexture('/textures/asphalt_color.jpg', asphaltMat, 'map', true, false);
  loadMaterialTexture('/textures/asphalt_normal.jpg', asphaltMat, 'normalMap');
  loadMaterialTexture('/textures/asphalt_roughness.jpg', asphaltMat, 'roughnessMap');

  const roadBaseGeometry = new THREE.PlaneGeometry(408, 408);
  scalePlaneGeometryUVs(roadBaseGeometry, 408, 408, 4);
  const roadBase = new THREE.Mesh(roadBaseGeometry, asphaltMat);
  roadBase.rotation.x = -Math.PI / 2;
  roadBase.position.y = 0.025;
  roadBase.receiveShadow = true;
  scene.add(roadBase);

  const brickCanvas = document.createElement('canvas');
  brickCanvas.width = 256;
  brickCanvas.height = 256;
  const brickContext = brickCanvas.getContext('2d')!;
  brickContext.fillStyle = '#77736d';
  brickContext.fillRect(0, 0, 256, 256);
  const brickColors = ['#9a4935', '#a6533b', '#8e4030', '#aa5940', '#974733'];
  for (let row = 0; row < 8; row++) {
    const brickY = row * 32 + 2;
    const offset = row % 2 === 0 ? 0 : -32;
    for (let col = -1; col < 5; col++) {
      const brickX = col * 64 + offset + 2;
      brickContext.fillStyle = brickColors[(row * 3 + col + 20) % brickColors.length];
      brickContext.fillRect(brickX, brickY, 60, 28);
      brickContext.fillStyle = 'rgba(255, 220, 190, 0.08)';
      brickContext.fillRect(brickX + 2, brickY + 2, 56, 2);
    }
  }
  const brickMap = new THREE.CanvasTexture(brickCanvas);
  brickMap.colorSpace = THREE.SRGBColorSpace;
  brickMap.wrapS = brickMap.wrapT = THREE.RepeatWrapping;
  brickMap.repeat.set(1, 1);
  brickMap.anisotropy = textureAnisotropy;

  const sidewalkBaseMat = new THREE.MeshStandardMaterial({ color: 0x77736d, roughness: 0.88 });
  const sidewalkTopMat = new THREE.MeshStandardMaterial({ map: brickMap, roughness: 0.88 });
  loadMaterialTexture('/textures/sidewalk_brick_color.jpg', sidewalkTopMat, 'map', true);
  loadMaterialTexture('/textures/sidewalk_brick_normal.jpg', sidewalkTopMat, 'normalMap');
  loadMaterialTexture('/textures/sidewalk_brick_roughness.jpg', sidewalkTopMat, 'roughnessMap');
  const curbMat = new THREE.MeshStandardMaterial({ color: 0xb9b8b2, roughness: 0.78 });
  const curbEdgeMat = new THREE.MeshStandardMaterial({ color: 0x3f4548, roughness: 0.9 });
  const curbGeometries: THREE.BufferGeometry[] = [];
  const sidewalkGeometries: THREE.BufferGeometry[] = [];
  const addCurbStrip = (width: number, depth: number, x: number, z: number) => {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(width, 0.18, depth), curbMat);
    curb.position.set(x, 0.09, z);
    curb.receiveShadow = true;
    scene.add(curb);
    curbGeometries.push(curb.geometry);

    const darkEdge = new THREE.Mesh(new THREE.BoxGeometry(width, 0.035, depth), curbEdgeMat);
    darkEdge.position.set(x, 0.035, z);
    scene.add(darkEdge);
    curbGeometries.push(darkEdge.geometry);
  };
  for (const padSpec of SIDEWALK_ISLANDS) {
    const padGeometry = new THREE.BoxGeometry(padSpec.w, 0.14, padSpec.d);
    const pad = new THREE.Mesh(padGeometry, sidewalkBaseMat);
    pad.position.set(padSpec.x, 0.07, padSpec.z);
    pad.receiveShadow = true;
    scene.add(pad);
    sidewalkGeometries.push(padGeometry);

    const topGeometry = new THREE.PlaneGeometry(padSpec.w, padSpec.d);
    scalePlaneGeometryUVs(topGeometry, padSpec.w, padSpec.d, 4);
    const top = new THREE.Mesh(topGeometry, sidewalkTopMat);
    top.rotation.x = -Math.PI / 2;
    top.position.set(padSpec.x, 0.142, padSpec.z);
    top.receiveShadow = true;
    scene.add(top);
    sidewalkGeometries.push(topGeometry);

    const curbWidth = 0.42;
    addCurbStrip(curbWidth, padSpec.d + curbWidth * 2, padSpec.x - padSpec.w / 2 - curbWidth / 2, padSpec.z);
    addCurbStrip(curbWidth, padSpec.d + curbWidth * 2, padSpec.x + padSpec.w / 2 + curbWidth / 2, padSpec.z);
    addCurbStrip(padSpec.w, curbWidth, padSpec.x, padSpec.z - padSpec.d / 2 - curbWidth / 2);
    addCurbStrip(padSpec.w, curbWidth, padSpec.x, padSpec.z + padSpec.d / 2 + curbWidth / 2);
  }

  const updateClouds = (dt: number) => {
    for (let i = 0; i < cloudSprites.length; i++) {
      const cloud = cloudSprites[i];
      if (!cloud.visible) continue;
      cloud.position.x += cloudSpeeds[i] * dt;
      if (cloud.position.x > 520) cloud.position.x = -520;
    }
  };

  const updateShadowTarget = (x: number, z: number) => {
    sunKey.target.position.set(x, 0, z);
    sunKey.position.set(x + 95, 72, z - 105);
  };

  const updateEnvironment = (timeOfDay: TimeOfDay, weather: Weather) => {
    const night = timeOfDay === 'night';
    const top = night ? 0x050b17 : weather === 'storm' ? 0x18212d : weather === 'rain' ? 0x344452 : weather === 'fog' ? 0x87949d : weather === 'snow' ? 0x7892a1 : 0x247ee7;
    const mid = night ? 0x1b2b45 : weather === 'storm' ? 0x303b48 : weather === 'rain' ? 0x667783 : weather === 'fog' ? 0xb5bec2 : weather === 'snow' ? 0xb8c9d2 : 0x78c5f4;
    const horizon = night ? 0x343546 : weather === 'storm' ? 0x55585a : weather === 'rain' ? 0x858e91 : weather === 'fog' ? 0xc3c7c5 : weather === 'snow' ? 0xe0e7e8 : 0xfff1d5;
    const skyUniforms = skyMat.uniforms;
    skyUniforms.uTop.value.setHex(top);
    skyUniforms.uMid.value.setHex(mid);
    skyUniforms.uHorizon.value.setHex(horizon);
    const fogHex = night ? 0x111827 : weather === 'fog' ? 0xb3bdc2 : weather === 'snow' ? 0xc2d0d5 : weather === 'storm' ? 0x39434e : weather === 'rain' ? 0x687781 : 0xdcefff;
    const fogDensity = weather === 'fog' ? 0.009 : weather === 'storm' ? 0.0042 : weather === 'rain' ? 0.0032 : weather === 'snow' ? 0.0028 : night ? 0.0024 : 0.0008;
    scene.background = new THREE.Color(horizon);
    scene.fog = new THREE.FogExp2(fogHex, fogDensity);
    for (const cloud of cloudSprites) {
      const cloudMaterial = cloud.material as THREE.SpriteMaterial;
      cloud.visible = !night;
      if (night) continue;
      if (weather === 'fog') {
        cloudMaterial.color.setHex(0xc6cccd);
        cloudMaterial.opacity = 0.82;
      } else if (weather === 'rain') {
        cloudMaterial.color.setHex(0xaeb6bc);
        cloudMaterial.opacity = 0.7;
      } else if (weather === 'storm') {
        cloudMaterial.color.setHex(0x737e87);
        cloudMaterial.opacity = 0.68;
      } else if (weather === 'snow') {
        cloudMaterial.color.setHex(0xe6edf0);
        cloudMaterial.opacity = 0.74;
      } else {
        cloudMaterial.color.setHex(0xffffff);
        cloudMaterial.opacity = 0.78;
      }
    }
    hemi.intensity = night ? 0.34 : weather === 'storm' ? 0.72 : weather === 'rain' ? 0.92 : weather === 'snow' ? 1.35 : 1.75;
    sunKey.color.setHex(night ? 0x879ac7 : weather === 'snow' ? 0xe5f2ff : weather === 'storm' ? 0xffd8a8 : weather === 'rain' ? 0xffedc2 : 0xfff4dc);
    sunKey.intensity = night ? 0.12 : weather === 'storm' ? 0.55 : weather === 'rain' ? 0.95 : weather === 'snow' ? 2.15 : 3.1;
    rimLight.intensity = night ? 0.42 : 0.72;
    depotGlow.intensity = night ? 26 : 4;
    apronGlow.intensity = night ? 10 : 1.5;
    asphaltMat.roughness = weather === 'rain' || weather === 'storm' ? 0.36 : 0.94;
    asphaltMat.color.setHex(weather === 'rain' || weather === 'storm' ? 0x8996a5 : 0xffffff);
  };
  updateEnvironment('day', 'clear');

  const offroadGround = new THREE.Mesh(
    new THREE.PlaneGeometry(138, 478),
    new THREE.MeshStandardMaterial({ color: 0x4d5a40, roughness: 0.98 }),
  );
  offroadGround.rotation.x = -Math.PI / 2;
  offroadGround.position.set(270, 0.027, 0);
  offroadGround.receiveShadow = true;
  scene.add(offroadGround);

  const gravelMap = createGravelTexture(maxAniso);
  const gravelMat = new THREE.MeshStandardMaterial({ color: 0xb2a58d, map: gravelMap, roughness: 1 });
  const addDirtRoad = (width: number, length: number, x: number, z: number) => {
    const road = new THREE.Mesh(new THREE.PlaneGeometry(width, length), gravelMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(x, 0.04, z);
    road.receiveShadow = true;
    scene.add(road);
  };
  addDirtRoad(9, 430, 235, 0);
  addDirtRoad(9, 430, 305, 0);
  addDirtRoad(78, 9, 270, -215);
  addDirtRoad(78, 9, 270, 215);
  addDirtRoad(42, 10, 214, 0);

  // Raised Sidewalk / Curb Islands under city blocks
  const sidewalkMat = new THREE.MeshStandardMaterial({
    color: 0x3b4250,
    roughness: 0.85,
    metalness: 0.08,
  });
  for (const padSpec of SIDEWALK_ISLANDS) {
    const pad = new THREE.Mesh(new THREE.BoxGeometry(padSpec.w, 0.14, padSpec.d), sidewalkMat);
    pad.position.set(padSpec.x, 0.07, padSpec.z);
    pad.receiveShadow = true;
    scene.add(pad);
  }

  // 4. Crisp 3-Lane Highway Markings, Edge Lines, Arterials & Zebra Crosswalks (Instanced for speed)
  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.62,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const yellowLineMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.62,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  // Solid edge & median lines on Grand N-S 3-Lane Highway (X = 32)
  for (const lx of [18.8, 45.2]) {
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 384), stripeMat);
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(lx, 0.045, 0);
    scene.add(edge);
  }
  for (const lx of [30.7, 33.3]) {
    const medLine = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 384), yellowLineMat);
    medLine.rotation.x = -Math.PI / 2;
    medLine.position.set(lx, 0.045, 0);
    scene.add(medLine);
  }

  // Solid edge & median lines on Grand E-W 3-Lane Expressway (Z = 50)
  for (const lz of [36.8, 63.2]) {
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(384, 0.28), stripeMat);
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(0, 0.045, lz);
    scene.add(edge);
  }
  for (const lz of [48.7, 51.3]) {
    const medLine = new THREE.Mesh(new THREE.PlaneGeometry(384, 0.24), yellowLineMat);
    medLine.rotation.x = -Math.PI / 2;
    medLine.position.set(0, 0.045, lz);
    scene.add(medLine);
  }

  // Secondary arterial center yellow lines (Mid-North Z=-84, Mid-South Z=118, West Collector X=-104, Outer Ring ±184)
  for (const zPos of [-84, 118, -184, 184]) {
    const line = new THREE.Mesh(new THREE.PlaneGeometry(368, 0.22), yellowLineMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.045, zPos);
    scene.add(line);
  }
  for (const xPos of [-104, -184, 184]) {
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 368), yellowLineMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(xPos, 0.045, 0);
    scene.add(line);
  }

  // Instanced dashed white lane dividers across ALL 3-lane highway lanes + zebra crosswalks!
  const dashTransforms: Array<{ x: number; z: number; rotY: number; sx: number; sz: number }> = [];
  // 4 dashed dividers on Grand N-S 3-Lane Highway (separating 3 SB lanes & 3 NB lanes)
  for (const lx of [22.8, 26.8, 37.2, 41.2]) {
    for (let z = -184; z <= 184; z += 9) {
      if (Math.abs(z - 50) < 16 || Math.abs(z + 84) < 7 || Math.abs(z - 118) < 7) continue;
      dashTransforms.push({ x: lx, z, rotY: 0, sx: 0.22, sz: 3.8 });
    }
  }
  // 4 dashed dividers on Grand E-W 3-Lane Expressway (separating 3 WB lanes & 3 EB lanes)
  for (const lz of [40.8, 44.8, 55.2, 59.2]) {
    for (let x = -184; x <= 184; x += 9) {
      if (Math.abs(x - 32) < 16 || Math.abs(x + 104) < 7) continue;
      dashTransforms.push({ x, z: lz, rotY: Math.PI / 2, sx: 0.22, sz: 3.8 });
    }
  }
  // Zebra crosswalk bars at pedestrian crossings
  const crosswalks: Array<{ x: number; z: number; dir: 'x' | 'z' }> = [
    { x: 96, z: -31, dir: 'x' },
    { x: 96, z: -37, dir: 'x' },
    { x: 52, z: -34, dir: 'z' },
    { x: -12, z: 24, dir: 'x' },
    { x: -104, z: 28, dir: 'z' },
  ];
  for (const cw of crosswalks) {
    for (let k = -3; k <= 3; k++) {
      if (cw.dir === 'x') {
        dashTransforms.push({ x: cw.x + k * 0.9, z: cw.z, rotY: 0, sx: 0.45, sz: 2.6 });
      } else {
        dashTransforms.push({ x: cw.x, z: cw.z + k * 0.9, rotY: Math.PI / 2, sx: 0.45, sz: 2.6 });
      }
    }
  }

  // Four-way signal heads on the highway and urban junctions.
  const signalPoleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.34 });
  const signalHousingMat = new THREE.MeshStandardMaterial({ color: 0x111827, metalness: 0.25, roughness: 0.62 });
  const signalPoleGeo = new THREE.CylinderGeometry(0.12, 0.17, 5.2, 8);
  const signalHousingGeo = new THREE.BoxGeometry(0.62, 1.72, 0.4);
  const signalLensGeo = new THREE.SphereGeometry(0.17, 10, 8);
  const addTrafficSignalPost = (x: number, z: number, axis: 'ns' | 'ew', facing: number) => {
    const post = new THREE.Group();
    const pole = new THREE.Mesh(signalPoleGeo, signalPoleMat);
    pole.position.y = 2.6;
    pole.castShadow = true;
    post.add(pole);

    const housing = new THREE.Mesh(signalHousingGeo, signalHousingMat);
    housing.position.set(0, 4.25, 0);
    housing.rotation.y = facing;
    post.add(housing);

    const signalSet = signalMaterials[axis];
    const lensY = [4.78, 4.25, 3.72];
    const lensMaterials = [signalSet.red, signalSet.amber, signalSet.green];
    for (const face of [-1, 1]) {
      lensY.forEach((y, index) => {
        const lens = new THREE.Mesh(signalLensGeo, lensMaterials[index]);
        lens.position.set(0, y, face * 0.22);
        post.add(lens);
      });
    }
    post.position.set(x, 0, z);
    scene.add(post);
  };

  for (const { x, z } of TRAFFIC_SIGNAL_INTERSECTIONS) {
    addTrafficSignalPost(x - 17, z - 17, 'ns', 0);
    addTrafficSignalPost(x + 17, z + 17, 'ns', Math.PI);
    addTrafficSignalPost(x - 17, z + 17, 'ew', Math.PI / 2);
    addTrafficSignalPost(x + 17, z - 17, 'ew', -Math.PI / 2);
  }

  const updateTrafficSignals = (timeSeconds: number) => {
    const nsState = getTrafficSignalState('ns', timeSeconds);
    const ewState = getTrafficSignalState('ew', timeSeconds);
    for (const [axis, state] of [['ns', nsState], ['ew', ewState]] as const) {
      const materials = signalMaterials[axis];
      materials.red.emissiveIntensity = state === 'red' ? 2.2 : 0.08;
      materials.amber.emissiveIntensity = state === 'amber' ? 2.2 : 0.08;
      materials.green.emissiveIntensity = state === 'green' ? 2.2 : 0.08;
    }
  };

  const dashGeo = new THREE.PlaneGeometry(1, 1);
  dashGeo.rotateX(-Math.PI / 2);
  const dashInst = new THREE.InstancedMesh(dashGeo, stripeMat, dashTransforms.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashTransforms.length; i++) {
    const dt = dashTransforms[i];
    dummy.position.set(dt.x, 0.046, dt.z);
    dummy.rotation.set(0, dt.rotY, 0);
    dummy.scale.set(dt.sx, 1, dt.sz);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  }
  dashInst.instanceMatrix.needsUpdate = true;
  dashInst.computeBoundingSphere();
  scene.add(dashInst);

  // Overhead 3-Lane Highway Steel Gantries
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.35 });
  const signMat = new THREE.MeshStandardMaterial({
    color: 0x065f46,
    emissive: 0x047857,
    emissiveIntensity: 0.35,
    roughness: 0.45,
  });
  const signTextBarMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xe2e8f0,
    emissiveIntensity: 0.65,
  });
  const addHighwayGantry = (gx: number, gz: number, rotY: number) => {
    const g = new THREE.Group();
    g.position.set(gx, 0, gz);
    g.rotation.y = rotY;
    for (const px of [-14.2, 14.2]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 7.6, 10), gantryMat);
      post.position.set(px, 3.8, 0);
      g.add(post);
    }
    const truss = new THREE.Mesh(new THREE.BoxGeometry(29.2, 0.55, 0.55), gantryMat);
    truss.position.set(0, 7.4, 0);
    g.add(truss);
    for (const sx of [-7.0, 7.0]) {
      const board = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.85, 0.16), signMat);
      board.position.set(sx, 7.3, 0);
      g.add(board);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.28, 0.2), signTextBarMat);
      bar.position.set(sx, 7.35, 0);
      g.add(bar);
    }
    scene.add(g);
  };
  addHighwayGantry(32, -64, 0);
  addHighwayGantry(32, 92, 0);
  addHighwayGantry(-68, 50, Math.PI / 2);
  addHighwayGantry(102, 50, Math.PI / 2);

  // 5. Buildings, Depot Warehouse Bay, Shipping Containers, Medians & Bollards
  const wallFallbackMap = createCorrugatedTexture('#475569', '#f59e0b', textureAnisotropy);
  wallFallbackMap.repeat.set(1, 1);
  const concreteWallMat = new THREE.MeshStandardMaterial({
    map: wallFallbackMap,
    roughness: 0.82,
    metalness: 0.1,
  });
  loadMaterialTexture('/textures/concrete_wall_color.jpg', concreteWallMat, 'map', true);
  loadMaterialTexture('/textures/concrete_wall_normal.jpg', concreteWallMat, 'normalMap');
  loadMaterialTexture('/textures/concrete_wall_roughness.jpg', concreteWallMat, 'roughnessMap');
  const roofTileMat = new THREE.MeshStandardMaterial({ color: 0x242b38, roughness: 0.82, metalness: 0.02 });
  loadMaterialTexture('/textures/roof_tile_color.jpg', roofTileMat, 'map', true);
  loadMaterialTexture('/textures/roof_tile_normal.jpg', roofTileMat, 'normalMap');
  loadMaterialTexture('/textures/roof_tile_roughness.jpg', roofTileMat, 'roughnessMap');
  const containerBlueMat = new THREE.MeshStandardMaterial({
    map: createCorrugatedTexture('#1e40af', '#cbd5e1', maxAniso),
    roughness: 0.55,
    metalness: 0.3,
  });
  const containerAmberMat = new THREE.MeshStandardMaterial({
    map: createCorrugatedTexture('#b45309', '#fde68a', maxAniso),
    roughness: 0.55,
    metalness: 0.3,
  });
  const containerRedMat = new THREE.MeshStandardMaterial({
    map: createCorrugatedTexture('#991b1b', '#e2e8f0', maxAniso),
    roughness: 0.55,
    metalness: 0.3,
  });
  const bollardMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.4, metalness: 0.25 });
  const bollardCapMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.7 });
  const barrierMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.78 });
  const medianMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.78 });
  const windowLitMat = new THREE.MeshStandardMaterial({
    color: 0xfde68a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  const ruralWindowMat = new THREE.MeshStandardMaterial({
    color: 0x7db7c7,
    emissive: 0x173a48,
    emissiveIntensity: 0.25,
    metalness: 0.18,
    roughness: 0.25,
  });
  const ruralDoorMat = new THREE.MeshStandardMaterial({ color: 0x713b2b, roughness: 0.74 });
  const ruralTrimMat = new THREE.MeshStandardMaterial({ color: 0xe9d59a, roughness: 0.78 });
  const ruralRoofGeo = new THREE.ConeGeometry(5.6, 2.8, 4);
  ruralRoofGeo.rotateY(Math.PI / 4);
  const ruralRoofUv = ruralRoofGeo.getAttribute('uv');
  if (ruralRoofUv) {
    for (let i = 0; i < ruralRoofUv.count; i++) {
      ruralRoofUv.setXY(i, ruralRoofUv.getX(i) * (Math.PI * 5.6 / 4), ruralRoofUv.getY(i) * (2.8 / 4));
    }
    ruralRoofUv.needsUpdate = true;
  }
  const ruralWindowGeo = new THREE.BoxGeometry(1.35, 1.05, 0.12);
  const ruralDoorGeo = new THREE.BoxGeometry(1.05, 2.25, 0.14);
  const ruralPorchGeo = new THREE.BoxGeometry(3.9, 0.2, 1.4);

  // Depot Warehouse Canopy Roof
  const depotRoofGeo = new THREE.BoxGeometry(24, 0.55, 36);
  scaleBoxGeometryUVs(depotRoofGeo, 24, 0.55, 36, 4);
  const depotRoof = new THREE.Mesh(depotRoofGeo, roofTileMat);
  depotRoof.position.set(-41, 8.7, -11);
  depotRoof.castShadow = true;
  scene.add(depotRoof);

  for (const lz of [-20, -12, -4]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.14, 4.2), windowLitMat);
    strip.position.set(-34, 8.35, lz);
    scene.add(strip);
  }

  for (let i = 0; i < WORLD_COLLIDERS.length; i++) {
    const col = WORLD_COLLIDERS[i];
    const w = col.halfW * 2;
    const d = col.halfD * 2;

    if (col.id.startsWith('gateway_pillar_')) continue;

    if (col.kind === 'bollard') {
      const grp = new THREE.Group();
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, col.height, 12), bollardMat);
      post.position.y = col.height * 0.5;
      post.castShadow = true;
      grp.add(post);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.18, 12), bollardCapMat);
      cap.position.y = col.height - 0.12;
      grp.add(cap);
      grp.position.set(col.x, 0.02, col.z);
      scene.add(grp);
      collidableMeshes.push(post);
      continue;
    }

    if (col.kind === 'median') {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, col.height, d), medianMat);
      mesh.position.set(col.x, col.height * 0.5 + 0.02, col.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      collidableMeshes.push(mesh);

      const capStrip = new THREE.Mesh(new THREE.BoxGeometry(Math.min(w, 0.26), 0.1, Math.min(d, 0.26) === 0.26 ? d : d), yellowLineMat);
      capStrip.position.set(col.x, col.height + 0.04, col.z);
      scene.add(capStrip);
      continue;
    }

    if (col.kind === 'container') {
      const mat =
        col.id.includes('2') ? containerAmberMat : col.id.includes('3') ? containerRedMat : containerBlueMat;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, col.height, d), mat);
      mesh.position.set(col.x, col.height * 0.5 + 0.02, col.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      collidableMeshes.push(mesh);
      continue;
    }

    if (col.kind === 'barrier') {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, col.height, d), barrierMat);
      mesh.position.set(col.x, col.height * 0.5 + 0.02, col.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      collidableMeshes.push(mesh);
      continue;
    }

    const isRuralHouse = col.id.startsWith('rural_house');
    const wallGeometry = new THREE.BoxGeometry(w, col.height, d);
    scaleBoxGeometryUVs(wallGeometry, w, col.height, d, 6);
    const bMesh = new THREE.Mesh(wallGeometry, concreteWallMat);
    bMesh.position.set(col.x, col.height * 0.5 + 0.02, col.z);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    scene.add(bMesh);
    collidableMeshes.push(bMesh);

    if (isRuralHouse) {
      const roof = new THREE.Mesh(ruralRoofGeo, roofTileMat);
      roof.position.set(col.x, col.height + 1.35, col.z);
      roof.castShadow = true;
      scene.add(roof);

      const porch = new THREE.Mesh(ruralPorchGeo, ruralTrimMat);
      porch.position.set(col.x, 2.9, col.z + col.halfD + 0.5);
      porch.castShadow = true;
      scene.add(porch);

      const door = new THREE.Mesh(ruralDoorGeo, ruralDoorMat);
      door.position.set(col.x, 1.15, col.z + col.halfD + 0.1);
      scene.add(door);

      for (const side of [-1, 1]) {
        const window = new THREE.Mesh(ruralWindowGeo, ruralWindowMat);
        window.position.set(col.x + side * 2.25, 2.45, col.z + col.halfD + 0.09);
        scene.add(window);

        const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.8, 0.16), ruralTrimMat);
        post.position.set(col.x + side * 1.55, 1.42, col.z + col.halfD + 1.05);
        post.castShadow = true;
        scene.add(post);
      }
      continue;
    }

    if (col.kind === 'building' && !col.id.startsWith('wh_')) {
      const corniceWidth = w + 0.4;
      const corniceDepth = d + 0.4;
      const corniceGeometry = new THREE.BoxGeometry(corniceWidth, 0.45, corniceDepth);
      scaleBoxGeometryUVs(corniceGeometry, corniceWidth, 0.45, corniceDepth, 4);
      const cornice = new THREE.Mesh(corniceGeometry, roofTileMat);
      cornice.position.set(col.x, col.height + 0.2, col.z);
      scene.add(cornice);

      const winBand = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, 0.75, d * 0.7), windowLitMat);
      winBand.position.set(col.x, col.height * 0.62, col.z);
      scene.add(winBand);
    }
  }

  // Decorative gateway over the east-west expressway.
  const gatewayGroup = new THREE.Group();
  gatewayGroup.position.set(60, 0, 50);
  const gatewayGeometries: THREE.BufferGeometry[] = [];
  const gatewayBlueMat = new THREE.MeshStandardMaterial({ color: 0x1261ad, roughness: 0.62 });
  const gatewayWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf4f7f8, roughness: 0.72 });
  const gatewayPillarMat = new THREE.MeshStandardMaterial({ color: 0x175c9e, roughness: 0.7 });
  const addGatewayBox = (
    width: number,
    height: number,
    depth: number,
    x: number,
    y: number,
    z: number,
    material: THREE.Material,
  ) => {
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    gatewayGroup.add(mesh);
    gatewayGeometries.push(geometry);
    return mesh;
  };

  for (const pillarZ of [-15.5, 15.5]) {
    const pillar = addGatewayBox(2.2, 9.5, 2.2, 0, 4.75, pillarZ, gatewayPillarMat);
    collidableMeshes.push(pillar);
    addGatewayBox(2.6, 0.55, 2.6, 0, 0.275, pillarZ, gatewayBlueMat);
    addGatewayBox(2.3, 0.3, 2.3, 0, 0.72, pillarZ, gatewayWhiteMat);
    addGatewayBox(2.28, 0.34, 2.28, 0, 8.86, pillarZ, gatewayWhiteMat);
    addGatewayBox(0.24, 6.9, 0.12, -1.14, 4.9, pillarZ, gatewayWhiteMat);
    addGatewayBox(0.24, 6.9, 0.12, 1.14, 4.9, pillarZ, gatewayWhiteMat);

    const capGeometry = new THREE.ConeGeometry(1.7, 1.5, 4);
    capGeometry.rotateY(Math.PI / 4);
    const cap = new THREE.Mesh(capGeometry, gatewayBlueMat);
    cap.position.set(0, 10.75, pillarZ);
    cap.castShadow = true;
    gatewayGroup.add(cap);
    gatewayGeometries.push(capGeometry);
    addGatewayBox(2.3, 0.18, 2.3, 0, 9.62, pillarZ, gatewayWhiteMat);
  }

  addGatewayBox(2.4, 1.8, 33.2, 0, 9.8, 0, gatewayBlueMat);
  const gatewayCanvas = document.createElement('canvas');
  gatewayCanvas.width = 1024;
  gatewayCanvas.height = 256;
  const gatewayContext = gatewayCanvas.getContext('2d')!;
  const bannerGradient = gatewayContext.createLinearGradient(0, 0, 1024, 256);
  bannerGradient.addColorStop(0, '#0b4f91');
  bannerGradient.addColorStop(0.5, '#176fbd');
  bannerGradient.addColorStop(1, '#0b4f91');
  gatewayContext.fillStyle = bannerGradient;
  gatewayContext.fillRect(0, 0, 1024, 256);
  gatewayContext.strokeStyle = '#eaf6ff';
  gatewayContext.lineWidth = 12;
  gatewayContext.strokeRect(8, 8, 1008, 240);
  gatewayContext.fillStyle = '#ffffff';
  gatewayContext.font = 'bold 112px system-ui, sans-serif';
  gatewayContext.textAlign = 'center';
  gatewayContext.textBaseline = 'middle';
  gatewayContext.shadowColor = 'rgba(0, 0, 0, 0.45)';
  gatewayContext.shadowBlur = 10;
  gatewayContext.fillText('SELAMAT JALAN', 512, 132);
  const gatewayTextMap = new THREE.CanvasTexture(gatewayCanvas);
  gatewayTextMap.colorSpace = THREE.SRGBColorSpace;
  const gatewayBackTextMap = gatewayTextMap.clone();
  gatewayBackTextMap.repeat.x = -1;
  gatewayBackTextMap.offset.x = 1;
  const gatewayFrontTextMat = new THREE.MeshBasicMaterial({ map: gatewayTextMap, side: THREE.DoubleSide });
  const gatewayBackTextMat = new THREE.MeshBasicMaterial({ map: gatewayBackTextMap, side: THREE.DoubleSide });
  for (const [x, rotationY, material] of [
    [-1.21, -Math.PI / 2, gatewayFrontTextMat],
    [1.21, Math.PI / 2, gatewayBackTextMat],
  ] as const) {
    const textGeometry = new THREE.PlaneGeometry(27, 1.15);
    const textPanel = new THREE.Mesh(textGeometry, material);
    textPanel.position.set(x, 9.82, 0);
    textPanel.rotation.y = rotationY;
    gatewayGroup.add(textPanel);
    gatewayGeometries.push(textGeometry);
  }
  scene.add(gatewayGroup);

  // Fuel Station Canopy over fuel_p1 & fuel_p2 (X=-136, Z=76)
  const fuelRoofGeometry = new THREE.BoxGeometry(20, 0.55, 7);
  scaleBoxGeometryUVs(fuelRoofGeometry, 20, 0.55, 7, 4);
  const fuelRoof = new THREE.Mesh(fuelRoofGeometry, roofTileMat);
  fuelRoof.position.set(-136, 5.25, 76);
  fuelRoof.castShadow = true;
  scene.add(fuelRoof);

  // 6. Precision Parking & Freight Trailer Bays
  for (const bay of PARKING_BAYS) {
    const bayGroup = new THREE.Group();
    bayGroup.position.set(bay.x, 0.048, bay.z);
    bayGroup.rotation.y = bay.heading;

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 1.35,
      roughness: 0.3,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const hw = bay.width * 0.5;
    const hl = bay.length * 0.5;
    const barThick = 0.24;

    const leftBar = new THREE.Mesh(new THREE.PlaneGeometry(barThick, bay.length), frameMat);
    leftBar.rotation.x = -Math.PI / 2;
    leftBar.position.set(-hw, 0, 0);
    bayGroup.add(leftBar);

    const rightBar = new THREE.Mesh(new THREE.PlaneGeometry(barThick, bay.length), frameMat);
    rightBar.rotation.x = -Math.PI / 2;
    rightBar.position.set(hw, 0, 0);
    bayGroup.add(rightBar);

    const frontBar = new THREE.Mesh(new THREE.PlaneGeometry(bay.width + barThick, barThick), frameMat);
    frontBar.rotation.x = -Math.PI / 2;
    frontBar.position.set(0, 0, hl);
    bayGroup.add(frontBar);

    const backBar = new THREE.Mesh(new THREE.PlaneGeometry(bay.width + barThick, barThick), frameMat);
    backBar.rotation.x = -Math.PI / 2;
    backBar.position.set(0, 0, -hl);
    bayGroup.add(backBar);

    for (const cx of [-hw, hw]) {
      for (const cz of [-hl, hl]) {
        const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.15, 0.6, 8), frameMat);
        cone.position.set(cx, 0.3, cz);
        bayGroup.add(cone);
      }
    }

    scene.add(bayGroup);
    bayVisuals.set(bay.id, { id: bay.id, frameMat });
  }

  // 7. Instanced Tropical Palm Trees across the 480m World
  const palmPositions: Array<[number, number]> = [
    [-64, -28], [-64, -22], [-66, 20], [-52, 24], [-18, -36],
    [14, -120], [14, -70], [14, -22], [14, 72], [14, 130], [14, 170],
    [50, -120], [50, -70], [50, -22], [50, 72], [50, 130], [50, 170],
    [-198, -198], [-150, -198], [-100, -198], [-50, -198], [0, -198], [60, -198], [120, -198], [198, -198],
    [198, -140], [198, -80], [198, -20], [198, 40], [198, 100], [198, 160], [198, 198],
    [140, 198], [80, 198], [0, 198], [-60, 198], [-120, 198], [-198, 198],
    [-198, 140], [-198, 80], [-198, 20], [-198, -40], [-198, -100], [-198, -150],
    [218, -170], [218, -110], [218, -52], [218, 52], [218, 110], [218, 170],
    [320, -170], [320, -110], [320, -52], [320, 52], [320, 110], [320, 170],
  ];

  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.36, 8.2, 8);
  trunkGeo.translate(0, 4.1, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4e3c30, roughness: 0.92 });
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, palmPositions.length);
  trunkInst.castShadow = true;

  const frondParts: THREE.BufferGeometry[] = [];
  for (let f = 0; f < 7; f++) {
    const angle = (f / 7) * Math.PI * 2;
    const frond = new THREE.BoxGeometry(0.62, 0.12, 3.3);
    frond.translate(0, 0, 1.55);
    frond.rotateX(0.32);
    frond.rotateY(angle);
    frond.translate(0, 8.2, 0);
    frondParts.push(frond);
  }
  const crownGeo = mergeGeometries(frondParts);
  frondParts.forEach((g) => g.dispose());
  const crownMat = new THREE.MeshStandardMaterial({ color: 0x264e34, roughness: 0.82 });
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, palmPositions.length);
  crownInst.castShadow = true;

  const tintColor = new THREE.Color();
  palmPositions.forEach(([px, pz], idx) => {
    const scale = 0.85 + ((idx * 37) % 30) / 100;
    const tiltX = (((idx * 13) % 10) - 5) * 0.015;
    const tiltZ = (((idx * 23) % 10) - 5) * 0.015;
    dummy.position.set(px, 0, pz);
    dummy.rotation.set(tiltX, idx * 1.1, tiltZ);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(idx, dummy.matrix);
    crownInst.setMatrixAt(idx, dummy.matrix);

    const gShift = 0.88 + ((idx * 19) % 24) / 100;
    tintColor.setRGB(0.2 * gShift, 0.42 * gShift, 0.26 * gShift);
    crownInst.setColorAt(idx, tintColor);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  crownInst.computeBoundingSphere();
  scene.add(trunkInst);
  scene.add(crownInst);

  // Broadleaf roadside and park trees; keep trunks clear of road corridors and colliders.
  const broadleafSites: Array<[number, number]> = [];
  for (const x of [-210, 210]) {
    for (const z of [-150, -75, 0, 75, 150]) broadleafSites.push([x, z]);
  }
  for (const z of [-210, 210]) {
    for (const x of [-150, -75, 0, 75, 150]) broadleafSites.push([x, z]);
  }
  broadleafSites.push(
    [-8, -130], [8, -130], [-78, -45], [-78, -30],
    [-8, 92], [8, 92], [-8, 145], [8, 145],
  );
  const treeClearance = 3.5;
  const roadClearanceRects = [
    { x: 32, z: 0, halfW: 15, halfD: 204 },
    { x: 0, z: 50, halfW: 204, halfD: 15 },
    { x: -184, z: 0, halfW: 9, halfD: 204 },
    { x: 184, z: 0, halfW: 9, halfD: 204 },
    { x: 0, z: -184, halfW: 204, halfD: 9 },
    { x: 0, z: 184, halfW: 204, halfD: 9 },
    { x: 0, z: -84, halfW: 184, halfD: 8 },
    { x: 0, z: 118, halfW: 184, halfD: 8 },
    { x: -104, z: 0, halfW: 8, halfD: 184 },
    { x: 96, z: -82, halfW: 4, halfD: 88 },
    { x: 134, z: -82, halfW: 4, halfD: 88 },
    { x: 110, z: -34, halfW: 72, halfD: 4 },
    { x: 110, z: -132, halfW: 72, halfD: 4 },
    { x: 235, z: 0, halfW: 4.5, halfD: 215 },
    { x: 305, z: 0, halfW: 4.5, halfD: 215 },
    { x: 270, z: -215, halfW: 39, halfD: 4.5 },
    { x: 270, z: 215, halfW: 39, halfD: 4.5 },
    { x: 214, z: 0, halfW: 21, halfD: 5 },
  ];
  const safeBroadleafSites = broadleafSites.filter(([x, z]) => {
    const nearCollider = WORLD_COLLIDERS.some(
      (collider) =>
        Math.abs(x - collider.x) < collider.halfW + treeClearance &&
        Math.abs(z - collider.z) < collider.halfD + treeClearance,
    );
    const nearRoad = roadClearanceRects.some(
      (road) => Math.abs(x - road.x) < road.halfW + treeClearance &&
        Math.abs(z - road.z) < road.halfD + treeClearance,
    );
    return !nearCollider && !nearRoad;
  });

  const broadleafTrunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 6.4, 9);
  broadleafTrunkGeo.translate(0, 3.2, 0);
  const broadleafTrunkMat = new THREE.MeshStandardMaterial({ color: 0x68452e, roughness: 0.94 });
  const broadleafTrunks = new THREE.InstancedMesh(broadleafTrunkGeo, broadleafTrunkMat, safeBroadleafSites.length);
  broadleafTrunks.castShadow = true;

  const broadleafCanopyGeo = new THREE.IcosahedronGeometry(1, 1);
  const broadleafCanopyMats = [
    new THREE.MeshStandardMaterial({ color: 0x347044, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x438348, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x55934c, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x2d633a, roughness: 0.9 }),
  ];
  const broadleafCanopies = broadleafCanopyMats.map(
    (material) => new THREE.InstancedMesh(broadleafCanopyGeo, material, safeBroadleafSites.length),
  );
  const canopyLobes: Array<[number, number, number, number, number, number]> = [
    [0, 5.85, 0, 2.25, 2.0, 2.15],
    [-1.35, 5.35, 0.2, 1.75, 1.55, 1.8],
    [1.35, 5.45, -0.2, 1.8, 1.6, 1.75],
    [0.1, 6.75, 0.7, 1.8, 1.65, 1.75],
  ];
  const canopyTint = new THREE.Color();
  safeBroadleafSites.forEach(([x, z], index) => {
    const scale = 0.9 + ((index * 17) % 25) / 100;
    const yaw = index * 1.73;
    dummy.position.set(x, 0, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    broadleafTrunks.setMatrixAt(index, dummy.matrix);

    const tint = 0.9 + ((index * 13) % 18) / 100;
    for (let lobeIndex = 0; lobeIndex < canopyLobes.length; lobeIndex++) {
      const [offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ] = canopyLobes[lobeIndex];
      const rotatedX = offsetX * Math.cos(yaw) + offsetZ * Math.sin(yaw);
      const rotatedZ = -offsetX * Math.sin(yaw) + offsetZ * Math.cos(yaw);
      dummy.position.set(x + rotatedX * scale, offsetY * scale, z + rotatedZ * scale);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(sizeX * scale, sizeY * scale, sizeZ * scale);
      dummy.updateMatrix();
      broadleafCanopies[lobeIndex].setMatrixAt(index, dummy.matrix);
      canopyTint.setRGB(tint, tint, tint);
      broadleafCanopies[lobeIndex].setColorAt(index, canopyTint);
    }
  });
  broadleafTrunks.instanceMatrix.needsUpdate = true;
  broadleafTrunks.computeBoundingSphere();
  for (const canopy of broadleafCanopies) {
    canopy.instanceMatrix.needsUpdate = true;
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
    canopy.castShadow = true;
    canopy.computeBoundingSphere();
    scene.add(canopy);
  }
  scene.add(broadleafTrunks);

  // 8. Instanced Highway & Boulevard Streetlights
  const lightPositions: Array<[number, number, number]> = [
    [16.5, -140, 0], [16.5, -95, 0], [16.5, -45, 0], [16.5, 0, 0], [16.5, 80, 0], [16.5, 140, 0],
    [47.5, -140, Math.PI], [47.5, -95, Math.PI], [47.5, -45, Math.PI], [47.5, 0, Math.PI], [47.5, 80, Math.PI], [47.5, 140, Math.PI],
    [-140, 34.5, Math.PI / 2], [-70, 34.5, Math.PI / 2], [-10, 34.5, Math.PI / 2], [90, 34.5, Math.PI / 2], [150, 34.5, Math.PI / 2],
    [-140, 65.5, -Math.PI / 2], [-70, 65.5, -Math.PI / 2], [-10, 65.5, -Math.PI / 2], [90, 65.5, -Math.PI / 2], [150, 65.5, -Math.PI / 2],
  ];
  const poleGeo = new THREE.CylinderGeometry(0.1, 0.15, 7.2, 8);
  poleGeo.translate(0, 3.6, 0);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.35 });
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, lightPositions.length);

  const lampGeo = new THREE.BoxGeometry(1.1, 0.18, 0.4);
  lampGeo.translate(0.45, 7.15, 0);
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xfbbf24,
    emissiveIntensity: 1.8,
  });
  const lampInst = new THREE.InstancedMesh(lampGeo, lampMat, lightPositions.length);

  lightPositions.forEach(([lx, lz, rot], idx) => {
    dummy.position.set(lx, 0, lz);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poleInst.setMatrixAt(idx, dummy.matrix);
    lampInst.setMatrixAt(idx, dummy.matrix);
  });
  poleInst.instanceMatrix.needsUpdate = true;
  lampInst.instanceMatrix.needsUpdate = true;
  poleInst.computeBoundingSphere();
  lampInst.computeBoundingSphere();
  scene.add(poleInst);
  scene.add(lampInst);

  return {
    collidableMeshes,
    bayVisuals,
    updateTrafficSignals,
    updateEnvironment,
    updateClouds,
    updateShadowTarget,
    dispose: () => {
      disposed = true;
      skyGeo.dispose();
      skyMat.dispose();
      cloudTexture.dispose();
      cloudSprites.forEach((cloud) => (cloud.material as THREE.SpriteMaterial).dispose());
      brickMap.dispose();
      sidewalkGeometries.forEach((geometry) => geometry.dispose());
      curbGeometries.forEach((geometry) => geometry.dispose());
      sidewalkBaseMat.dispose();
      sidewalkTopMat.dispose();
      asphaltMat.dispose();
      curbMat.dispose();
      curbEdgeMat.dispose();
      grassTexture.dispose();
      broadleafTrunkGeo.dispose();
      broadleafTrunkMat.dispose();
      broadleafCanopyGeo.dispose();
      broadleafCanopyMats.forEach((material) => material.dispose());
      concreteWallMat.dispose();
      wallFallbackMap.dispose();
      roofTileMat.dispose();
      gatewayGeometries.forEach((geometry) => geometry.dispose());
      gatewayBlueMat.dispose();
      gatewayWhiteMat.dispose();
      gatewayPillarMat.dispose();
      gatewayTextMap.dispose();
      gatewayBackTextMap.dispose();
      gatewayFrontTextMat.dispose();
      gatewayBackTextMat.dispose();
      asphaltMap.dispose();
      asphaltRough.dispose();
      loadedTextures.forEach((texture) => texture.dispose());
      gravelMap.dispose();
      dashGeo.dispose();
      signalPoleGeo.dispose();
      signalHousingGeo.dispose();
      signalLensGeo.dispose();
      signalPoleMat.dispose();
      signalHousingMat.dispose();
      Object.values(signalMaterials).forEach((set) => Object.values(set).forEach((mat) => mat.dispose()));
    },
  };
}
