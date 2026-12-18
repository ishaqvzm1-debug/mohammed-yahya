import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ProceduralVehicleAudio } from '../audio/engineAudio';
import {
  setAutomaticSelector as applyAutomaticSelector,
  setDirectGear,
  shiftGearDown,
  shiftGearUp,
} from '../sim/gearbox';
import { createInitialPedestrians, stepPedestrians } from '../sim/pedestrians';
import { createInitialTraffic, stepTrafficAI } from '../sim/trafficAI';
import type {
  AutomaticGearSelector,
  CameraMode,
  ControlInputs,
  CustomCameraSettings,
  DriveControlKey,
  GamePhase,
  GearValue,
  HudSnapshot,
  PedestrianState,
  TrailerLivery,
  TrailerState,
  TrailerVariant,
  TimeOfDay,
  TurnSignal,
  VehicleId,
  VehiclePhysicsState,
  Weather,
} from '../sim/types';
import {
  HERO_SPAWN,
  HITCH_LOCAL_Z,
  TRAILER_VARIANT_SPECS,
  createInitialVehicleState,
  createInitialWorldTrailers,
  createTrailerState,
  evaluateParkingStatus,
  findNearbyHookableTrailer,
  stepVehiclePhysics,
  toggleWorldTrailerCoupling,
} from '../sim/vehiclePhysics';
import { VEHICLE_ORDER, VEHICLE_SPECS } from '../sim/vehicles';
import { PARKING_BAYS, WORLD_COLLIDERS, getZoneName } from '../sim/worldData';
import { buildPedestrianMesh, type PedestrianMeshHandle } from '../three/pedestrianModels';
import { createContactShadowTexture } from '../three/proceduralTextures';
import {
  type SemiTrailerRig,
  type TrafficMeshHandle,
  type VehicleRig,
  buildPlayerVehicleRig,
  buildSemiTrailerRig,
  buildTrafficVehicleMesh,
} from '../three/vehicleModels';
import { buildSimulationWorld } from '../three/worldBuilder';

export interface GameController {
  switchVehicle: (id: VehicleId) => void;
  cycleVehicle: () => void;
  shiftUp: () => void;
  shiftDown: () => void;
  setGear: (gear: GearValue) => boolean;
  setAutomaticSelector: (selector: AutomaticGearSelector) => void;
  setDriveControl: (key: DriveControlKey, amount: number) => void;
  toggleHandbrake: () => void;
  toggleAutoClutch: () => void;
  toggleAutomaticTransmission: () => void;
  toggleEngine: () => void;
  setTurnSignal: (signal: TurnSignal) => void;
  toggleLights: () => void;
  toggleTrailer: () => void;
  customizeTrailer: (variant: TrailerVariant, livery: TrailerLivery) => void;
  cycleCamera: () => void;
  setCameraMode: (mode: CameraMode) => void;
  setCustomCamera: (settings: CustomCameraSettings) => void;
  resetVehicle: () => void;
  teleportToBay: (bayId: string) => void;
  honk: () => void;
  toggleMute: () => boolean;
  initAudio: () => void;
  toggleVehicleMode: () => void;
}

interface GameCanvasProps {
  phase: GamePhase;
  selectedVehicle: VehicleId;
  timeOfDay: TimeOfDay;
  weather: Weather;
  customCamera: CustomCameraSettings;
  onCustomCameraChange: (next: CustomCameraSettings) => void;
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseChange: (nextPhase: GamePhase) => void;
  onBayCompleted: (bayId: string, bayName: string) => void;
  onMuteChange: (muted: boolean) => void;
}

const CAMERA_MODES: CameraMode[] = ['chase', 'cab', 'top', 'orbit', 'custom'];

// Pre-allocated scratch helpers (Zero-GC render loop)
const _camDesired = new THREE.Vector3();
const _camLook = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _dummyObj = new THREE.Object3D();
const _tempColor = new THREE.Color();

interface ParticleSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  scale: number;
  isSpark: boolean;
}

interface SignalLamps {
  left: THREE.MeshStandardMaterial;
  right: THREE.MeshStandardMaterial;
  dispose: () => void;
}

function addSignalLamps(rig: VehicleRig, width: number, length: number): SignalLamps {
  const geometry = new THREE.SphereGeometry(0.11, 10, 8);
  const left = new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xf59e0b, emissiveIntensity: 0.08 });
  const right = left.clone();
  for (const [side, material] of [[1, left], [-1, right]] as const) {
    for (const z of [length * 0.43, -length * 0.43]) {
      const lamp = new THREE.Mesh(geometry, material);
      lamp.position.set(side * width * 0.47, 0.88, z);
      rig.root.add(lamp);
    }
  }
  return {
    left,
    right,
    dispose: () => {
      geometry.dispose();
      left.dispose();
      right.dispose();
    },
  };
}

interface WeatherEffects {
  setWeather: (weather: Weather) => void;
  update: (dt: number, x: number, z: number) => void;
  dispose: () => void;
}

function createWeatherEffects(scene: THREE.Scene): WeatherEffects {
  const rainCount = 180;
  const rainPositions = new Float32Array(rainCount * 6);
  const resetRain = (index: number, initial: boolean) => {
    const offset = index * 6;
    const x = (Math.random() - 0.5) * 44;
    const y = initial ? Math.random() * 22 : 18 + Math.random() * 8;
    const z = (Math.random() - 0.5) * 44;
    rainPositions.set([x, y, z, x - 0.08, y - 0.72, z], offset);
  };
  for (let i = 0; i < rainCount; i++) resetRain(i, true);
  const rainGeometry = new THREE.BufferGeometry();
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  const rainMaterial = new THREE.LineBasicMaterial({ color: 0xcbdff2, transparent: true, opacity: 0.5 });
  const rain = new THREE.LineSegments(rainGeometry, rainMaterial);
  rain.visible = false;
  scene.add(rain);

  const snowCount = 220;
  const snowPositions = new Float32Array(snowCount * 3);
  const resetSnow = (index: number, initial: boolean) => {
    const offset = index * 3;
    snowPositions[offset] = (Math.random() - 0.5) * 44;
    snowPositions[offset + 1] = initial ? Math.random() * 22 : 18 + Math.random() * 8;
    snowPositions[offset + 2] = (Math.random() - 0.5) * 44;
  };
  for (let i = 0; i < snowCount; i++) resetSnow(i, true);
  const snowGeometry = new THREE.BufferGeometry();
  snowGeometry.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3));
  const snowMaterial = new THREE.PointsMaterial({
    color: 0xf1f5f9,
    size: 0.15,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
  });
  const snow = new THREE.Points(snowGeometry, snowMaterial);
  snow.visible = false;
  scene.add(snow);

  let weather: Weather = 'clear';
  return {
    setWeather: (nextWeather) => {
      weather = nextWeather;
      rain.visible = weather === 'rain' || weather === 'storm';
      snow.visible = weather === 'snow';
      rainMaterial.opacity = weather === 'storm' ? 0.72 : 0.5;
      rainMaterial.color.setHex(weather === 'storm' ? 0x9caec2 : 0xcbdff2);
    },
    update: (dt, x, z) => {
      rain.position.set(x, 0, z);
      snow.position.set(x, 0, z);
      const rainSpeed = weather === 'storm' ? 34 : 24;
      for (let i = 0; i < rainCount; i++) {
        const offset = i * 6;
        rainPositions[offset + 1] -= rainSpeed * dt;
        if (rainPositions[offset + 1] < 0) resetRain(i, false);
        else rainPositions[offset + 4] = rainPositions[offset + 1] - 0.72;
      }
      (rainGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      for (let i = 0; i < snowCount; i++) {
        const offset = i * 3;
        snowPositions[offset + 1] -= 2.3 * dt;
        snowPositions[offset] += Math.sin(performance.now() * 0.0007 + i) * dt * 0.45;
        if (snowPositions[offset + 1] < 0) resetSnow(i, false);
      }
      (snowGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    },
    dispose: () => {
      rainGeometry.dispose();
      rainMaterial.dispose();
      snowGeometry.dispose();
      snowMaterial.dispose();
      scene.remove(rain, snow);
    },
  };
}

const PARTICLE_POOL_SIZE = 48;

export const GameCanvas = forwardRef<GameController, GameCanvasProps>(function GameCanvas(
  {
    phase,
    selectedVehicle,
    timeOfDay,
    weather,
    customCamera,
    onCustomCameraChange,
    onHudUpdate,
    onPhaseChange,
    onBayCompleted,
    onMuteChange,
  },
  ref,
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;
  const selectedVehicleRef = useRef<VehicleId>(selectedVehicle);
  selectedVehicleRef.current = selectedVehicle;
  const driveControlsRef = useRef<Record<DriveControlKey, number> | null>(null);
  const keyboardClutchPressed = useRef(false);

  const customCamRef = useRef<CustomCameraSettings>(customCamera);
  customCamRef.current = customCamera;
  const environmentRef = useRef({ timeOfDay, weather });
  environmentRef.current = { timeOfDay, weather };

  const callbacksRef = useRef({
    onCustomCameraChange,
    onHudUpdate,
    onPhaseChange,
    onBayCompleted,
    onMuteChange,
  });
  callbacksRef.current = {
    onCustomCameraChange,
    onHudUpdate,
    onPhaseChange,
    onBayCompleted,
    onMuteChange,
  };

  const simRef = useRef<{
    vehicleId: VehicleId;
    playerState: VehiclePhysicsState;
    worldTrailers: TrailerState[];
    syncTrailerMesh: (tr: TrailerState) => void;
    rebuildAllTrailers: () => void;
    cameraMode: CameraMode;
    baysCompleted: Set<string>;
    parkHoldTimer: number;
    trailersDeliveredCount: number;
    trailerNotice: string | null;
    trailerNoticeTimer: number;
    shiftNotice: string | null;
    shiftNoticeTimer: number;
    audio: ProceduralVehicleAudio;
    switchRig: (id: VehicleId) => void;
    spawnParticles: (x: number, y: number, z: number, count: number, isSpark: boolean) => void;
    hitstopTimer: number;
    shakeTrauma: number;
    orbitAngle: number;
    snapCamera: boolean;
    onFoot: boolean;
    footX: number;
    footZ: number;
    footHeading: number;
    walkPhase: number;
    nearbyVehicleId: VehicleId | null;
  } | null>(null);

  const isClutchPressed = () =>
    keyboardClutchPressed.current || (driveControlsRef.current?.KeyC ?? 0) > 0.05;

  const canShift = () =>
    Boolean(
      simRef.current &&
        (simRef.current.playerState.gearbox.automaticTransmission ||
          simRef.current.playerState.gearbox.autoClutch ||
          isClutchPressed()),
    );

  const notifyClutchRequired = () => {
    const sim = simRef.current;
    if (!sim) return;
    sim.shiftNotice = 'Press and hold the clutch to shift gears';
    sim.shiftNoticeTimer = 2;
  };

  const toggleEngine = () => {
    const sim = simRef.current;
    if (!sim) return;
    const state = sim.playerState;
    state.engineOn = !state.engineOn;
    state.gearbox.stalled = false;
    state.gearbox.rpm = state.engineOn ? VEHICLE_SPECS[sim.vehicleId].idleRpm : 0;
  };

  const toggleVehicleMode = () => {
    const sim = simRef.current;
    if (!sim) return;
    if (!sim.onFoot) {
      if (Math.abs(sim.playerState.forwardSpeed) > 0.25) return;
      const spec = VEHICLE_SPECS[sim.vehicleId];
      sim.playerState.handbrake = true;
      if (sim.playerState.trailer) sim.playerState.trailer.attached = false;
      sim.footHeading = sim.playerState.heading;
      sim.footX = sim.playerState.x + Math.cos(sim.footHeading) * (spec.width * 0.5 + 2.8);
      sim.footZ = sim.playerState.z - Math.sin(sim.footHeading) * (spec.width * 0.5 + 2.8);
      sim.onFoot = true;
      sim.nearbyVehicleId = sim.vehicleId;
      sim.snapCamera = true;
      return;
    }

    const nearbyId = sim.nearbyVehicleId;
    if (!nearbyId) return;
    if (nearbyId !== sim.vehicleId) sim.switchRig(nearbyId);
    sim.onFoot = false;
    sim.snapCamera = true;
  };

  useImperativeHandle(ref, () => ({
    initAudio: () => {
      simRef.current?.audio.init();
    },
    switchVehicle: (id: VehicleId) => {
      const sim = simRef.current;
      if (!sim || sim.vehicleId === id) return;
      if (phaseRef.current === 'playing' && (!sim.onFoot || sim.nearbyVehicleId !== id)) return;
      sim.audio.init();
      sim.switchRig(id);
    },
    cycleVehicle: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.audio.init();
      const idx = VEHICLE_ORDER.indexOf(sim.vehicleId);
      const nextId = VEHICLE_ORDER[(idx + 1) % VEHICLE_ORDER.length];
      sim.switchRig(nextId);
    },
    shiftUp: () => {
      const sim = simRef.current;
      if (!sim) return;
      if (sim.playerState.gearbox.automaticTransmission) return;
      if (!canShift()) {
        notifyClutchRequired();
        return;
      }
      sim.audio.init();
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const res = shiftGearUp(sim.playerState.gearbox, sim.playerState.forwardSpeed, spec);
      if (res.shifted) {
        sim.playerState.gearbox = res.next;
        sim.audio.playGearShift();
      }
    },
    shiftDown: () => {
      const sim = simRef.current;
      if (!sim) return;
      if (sim.playerState.gearbox.automaticTransmission) return;
      if (!canShift()) {
        notifyClutchRequired();
        return;
      }
      sim.audio.init();
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const res = shiftGearDown(sim.playerState.gearbox, sim.playerState.forwardSpeed, spec);
      if (res.shifted) {
        sim.playerState.gearbox = res.next;
        sim.audio.playGearShift();
      }
    },
    setDriveControl: (key: DriveControlKey, amount: number) => {
      const driveControls = driveControlsRef.current;
      if (!driveControls) return;
      driveControls[key] = Math.max(0, Math.min(1, amount));
      if (amount > 0) {
        simRef.current?.audio.init();
      }
    },
    setGear: (gear: GearValue) => {
      const sim = simRef.current;
      if (!sim) return false;
      if (sim.playerState.gearbox.automaticTransmission) return false;
      if (!canShift()) {
        notifyClutchRequired();
        return false;
      }
      sim.audio.init();
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const res = setDirectGear(sim.playerState.gearbox, gear, sim.playerState.forwardSpeed, spec);
      if (res.shifted) {
        sim.playerState.gearbox = res.next;
        sim.audio.playGearShift();
      }
      return true;
    },
    setAutomaticSelector: (selector: AutomaticGearSelector) => {
      const sim = simRef.current;
      if (!sim?.playerState.gearbox.automaticTransmission) return;
      sim.audio.init();
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const res = applyAutomaticSelector(
        sim.playerState.gearbox,
        selector,
        sim.playerState.forwardSpeed,
        spec,
      );
      if (res.shifted) {
        sim.playerState.gearbox = res.next;
        sim.audio.playGearShift();
      }
    },
    toggleHandbrake: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.audio.init();
      sim.playerState.handbrake = !sim.playerState.handbrake;
      if (VEHICLE_SPECS[sim.vehicleId].hasAirBrakes) {
        sim.audio.playAirBrakeHiss();
      }
    },
    toggleAutoClutch: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.playerState.gearbox.autoClutch = !sim.playerState.gearbox.autoClutch;
    },
    toggleAutomaticTransmission: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.playerState.gearbox.automaticTransmission =
        !sim.playerState.gearbox.automaticTransmission;
    },
    toggleEngine,
    setTurnSignal: (signal) => {
      if (simRef.current) simRef.current.playerState.turnSignal = signal;
    },
    toggleLights: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.playerState.headlightsOn = !sim.playerState.headlightsOn;
      sim.playerState.roofLightsOn = sim.playerState.headlightsOn;
    },
    toggleTrailer: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.audio.init();
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const res = toggleWorldTrailerCoupling(sim.playerState, spec, sim.worldTrailers, PARKING_BAYS);
      sim.trailerNotice = res.message;
      sim.trailerNoticeTimer = 3.6;
      if (res.changed) {
        sim.audio.playAirBrakeHiss();
        if (res.droppedInBay) {
          sim.trailersDeliveredCount += 1;
          sim.baysCompleted.add(res.droppedInBay.id);
          sim.audio.playParkLockChime();
        }
      }
    },
    customizeTrailer: (variant: TrailerVariant, livery: TrailerLivery) => {
      const sim = simRef.current;
      if (!sim) return;
      sim.audio.init();
      const vSpec = TRAILER_VARIANT_SPECS[variant];
      const liveryTitle =
        livery === 'auman_silver'
          ? 'Auman Galaxy'
          : livery === 'ocean_blue'
            ? 'Pacific'
            : livery === 'crimson_haul'
              ? 'Apex'
              : 'Energy';
      const customName = `${liveryTitle} ${vSpec.label}`;

      if (sim.playerState.trailer && sim.playerState.trailer.attached) {
        const tr = sim.playerState.trailer;
        tr.variant = variant;
        tr.livery = livery;
        tr.name = customName;
        tr.length = vSpec.length;
        tr.width = vSpec.width;
        tr.massKg = vSpec.massKg;
        tr.kingpinToCenter = vSpec.kingpinToCenter;
        tr.kingpinToAxle = vSpec.kingpinToAxle;
        const sinH = Math.sin(sim.playerState.heading);
        const cosH = Math.cos(sim.playerState.heading);
        const hx = sim.playerState.x + sinH * HITCH_LOCAL_Z;
        const hz = sim.playerState.z + cosH * HITCH_LOCAL_Z;
        tr.x = hx - Math.sin(tr.heading) * tr.kingpinToCenter;
        tr.z = hz - Math.cos(tr.heading) * tr.kingpinToCenter;
        sim.syncTrailerMesh(tr);
        sim.trailerNotice = `Custom build ready: ${customName}`;
        sim.trailerNoticeTimer = 3.4;
      } else {
        // Spawn or update a custom trailer right in Depot Bay #1 so the driver can back in & hook it!
        const bay = PARKING_BAYS[0];
        let depotTr = sim.worldTrailers.find((t) => t.id === 'tr_custom_bay1');
        if (!depotTr) {
          depotTr = createTrailerState(
            'tr_custom_bay1',
            customName,
            variant,
            livery,
            bay.x,
            bay.z,
            bay.heading,
            false,
            bay.id,
          );
          sim.worldTrailers.push(depotTr);
        } else {
          depotTr.name = customName;
          depotTr.variant = variant;
          depotTr.livery = livery;
          depotTr.length = vSpec.length;
          depotTr.width = vSpec.width;
          depotTr.massKg = vSpec.massKg;
          depotTr.kingpinToCenter = vSpec.kingpinToCenter;
          depotTr.kingpinToAxle = vSpec.kingpinToAxle;
          depotTr.x = bay.x;
          depotTr.z = bay.z;
          depotTr.heading = bay.heading;
          depotTr.attached = false;
          depotTr.parkedBayId = bay.id;
        }
        sim.syncTrailerMesh(depotTr);
        sim.trailerNotice = `Staged ${customName} in ${bay.name}`;
        sim.trailerNoticeTimer = 4.0;
      }
    },
    cycleCamera: () => {
      const sim = simRef.current;
      if (!sim) return;
      const idx = CAMERA_MODES.indexOf(sim.cameraMode);
      sim.cameraMode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
      sim.snapCamera = true;
    },
    setCameraMode: (mode: CameraMode) => {
      if (simRef.current) {
        simRef.current.cameraMode = mode;
        simRef.current.snapCamera = true;
      }
    },
    setCustomCamera: (settings: CustomCameraSettings) => {
      customCamRef.current = settings;
      callbacksRef.current.onCustomCameraChange(settings);
    },
    resetVehicle: () => {
      const sim = simRef.current;
      if (!sim) return;
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const autoClutch = sim.playerState.gearbox.autoClutch;
      const automaticTransmission = sim.playerState.gearbox.automaticTransmission;
      sim.worldTrailers = createInitialWorldTrailers();
      for (const trailer of sim.worldTrailers) {
        if (trailer.attached) {
          trailer.attached = false;
          trailer.parkedBayId = PARKING_BAYS[0].id;
          trailer.x = PARKING_BAYS[0].x;
          trailer.z = PARKING_BAYS[0].z;
          trailer.heading = PARKING_BAYS[0].heading;
        }
      }
      sim.playerState = createInitialVehicleState(
        spec,
        HERO_SPAWN,
        autoClutch,
        false,
        null,
      );
      sim.playerState.engineOn = false;
      sim.playerState.gearbox.automaticTransmission = automaticTransmission;
      sim.playerState.handbrake = true;
      sim.onFoot = false;
      sim.nearbyVehicleId = null;
      sim.footX = HERO_SPAWN.x;
      sim.footZ = HERO_SPAWN.z;
      sim.footHeading = HERO_SPAWN.heading;
      sim.parkHoldTimer = 0;
      sim.snapCamera = true;
      sim.rebuildAllTrailers();
    },
    teleportToBay: (bayId: string) => {
      const sim = simRef.current;
      if (!sim) return;
      const bay = PARKING_BAYS.find((b) => b.id === bayId);
      if (!bay) return;
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const autoClutch = sim.playerState.gearbox.autoClutch;
      const automaticTransmission = sim.playerState.gearbox.automaticTransmission;
      const activeTrailer = sim.playerState.trailer;
      const approachDist = activeTrailer ? 22.0 : 18.0;
      const sx = bay.x - Math.sin(bay.heading) * approachDist;
      const sz = bay.z - Math.cos(bay.heading) * approachDist;
      sim.playerState = createInitialVehicleState(
        spec,
        { x: sx, z: sz, heading: bay.heading },
        autoClutch,
        Boolean(activeTrailer && activeTrailer.attached),
        activeTrailer,
      );
      sim.playerState.gearbox.automaticTransmission = automaticTransmission;
      sim.playerState.handbrake = false;
      sim.parkHoldTimer = 0;
      sim.snapCamera = true;
    },
    honk: () => {
      const sim = simRef.current;
      if (!sim) return;
      sim.audio.init();
      const cat = VEHICLE_SPECS[sim.vehicleId].category;
      sim.audio.playHorn(cat !== 'car');
    },
    toggleMute: () => {
      const sim = simRef.current;
      if (!sim) return false;
      const next = !sim.audio.isMuted();
      sim.audio.setMuted(next);
      callbacksRef.current.onMuteChange(next);
      return next;
    },
    toggleVehicleMode,
  }));

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: isSoftwareGl,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);

    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      54,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.15,
      720,
    );

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const shadowTex = createContactShadowTexture();
    const world = buildSimulationWorld(scene, maxAniso, isSoftwareGl);
    const weatherEffects = createWeatherEffects(scene);
    let activeEnvironment = '';

    // 2. Player Vehicle Rig & Persistent World Trailer Fleet
    let currentVehicleId: VehicleId = selectedVehicle;
    let worldTrailers = createInitialWorldTrailers();
    const starterTrailer = null;
    if (currentVehicleId !== 'auman_8x4') {
      for (const t of worldTrailers) {
        if (t.attached) {
          t.attached = false;
          t.parkedBayId = 'bay_depot_apron';
          t.x = PARKING_BAYS[0].x;
          t.z = PARKING_BAYS[0].z;
          t.heading = PARKING_BAYS[0].heading;
        }
      }
    } else {
      const stagedTrailer = worldTrailers.find((trailer) => trailer.attached);
      if (stagedTrailer) {
        stagedTrailer.attached = false;
        stagedTrailer.parkedBayId = PARKING_BAYS[0].id;
        stagedTrailer.x = PARKING_BAYS[0].x;
        stagedTrailer.z = PARKING_BAYS[0].z;
        stagedTrailer.heading = PARKING_BAYS[0].heading;
      }
    }

    let playerState = createInitialVehicleState(
      VEHICLE_SPECS[currentVehicleId],
      HERO_SPAWN,
      true,
      Boolean(starterTrailer),
      starterTrailer,
    );
    playerState.engineOn = false;
    playerState.handbrake = true;
    let playerRig: VehicleRig = buildPlayerVehicleRig(
      currentVehicleId,
      VEHICLE_SPECS[currentVehicleId],
      maxAniso,
      shadowTex,
    );
    let signalLamps = addSignalLamps(
      playerRig,
      VEHICLE_SPECS[currentVehicleId].width,
      VEHICLE_SPECS[currentVehicleId].length,
    );
    playerRig.root.position.set(playerState.x, 0, playerState.z);
    playerRig.root.rotation.y = playerState.heading;
    scene.add(playerRig.root);

    const garageSpots: Record<VehicleId, { x: number; z: number; heading: number }> = {
      auman_8x4: { x: -24, z: -8, heading: 0 },
      sport_coupe: { x: -13, z: -8, heading: Math.PI / 2 },
      city_bus: { x: 2, z: -8, heading: Math.PI / 2 },
      box_truck: { x: -13, z: 9, heading: Math.PI / 2 },
    };
    const parkedVehicleRigs = new Map<
      VehicleId,
      { rig: VehicleRig; lamps: SignalLamps; x: number; z: number; heading: number }
    >();
    for (const id of VEHICLE_ORDER) {
      if (id === currentVehicleId) continue;
      const spot = garageSpots[id];
      const rig = buildPlayerVehicleRig(id, VEHICLE_SPECS[id], maxAniso, shadowTex);
      const lamps = addSignalLamps(rig, VEHICLE_SPECS[id].width, VEHICLE_SPECS[id].length);
      rig.root.position.set(spot.x, 0, spot.z);
      rig.root.rotation.y = spot.heading;
      scene.add(rig.root);
      parkedVehicleRigs.set(id, { rig, lamps, ...spot });
    }

    const avatarState: PedestrianState = {
      id: 'player',
      x: playerState.x,
      z: playerState.z,
      heading: playerState.heading,
      speed: 0,
      baseSpeed: 0,
      walkPhase: 0,
      role: 'civilian',
      shirtHex: 0x26323b,
      pantsHex: 0x15191e,
      waypoints: [],
      wpIndex: 0,
      waiting: false,
    };
    const playerAvatar = buildPedestrianMesh(avatarState, shadowTex);
    const backpack = new THREE.Mesh(
      new THREE.BoxGeometry(0.38, 0.42, 0.18),
      new THREE.MeshStandardMaterial({ color: 0x202820, roughness: 0.94 }),
    );
    backpack.position.set(0, 1.08, -0.18);
    backpack.castShadow = true;
    playerAvatar.root.add(backpack);
    playerAvatar.root.visible = false;
    scene.add(playerAvatar.root);

    const trailerRigs = new Map<string, SemiTrailerRig>();
    const syncTrailerMesh = (tr: TrailerState) => {
      const prev = trailerRigs.get(tr.id);
      if (prev) {
        scene.remove(prev.root);
      }
      const rig = buildSemiTrailerRig(
        maxAniso,
        shadowTex,
        tr.variant,
        tr.livery,
        tr.length,
        tr.kingpinToCenter,
      );
      rig.root.position.set(tr.x, 0, tr.z);
      rig.root.rotation.y = tr.heading;
      rig.landingGearGroup.position.y = tr.attached ? 0.42 : 0.0;
      scene.add(rig.root);
      trailerRigs.set(tr.id, rig);
    };

    const rebuildAllTrailers = () => {
      trailerRigs.forEach((rig) => scene.remove(rig.root));
      trailerRigs.clear();
      const activeTrailers = simRef.current ? simRef.current.worldTrailers : worldTrailers;
      for (const tr of activeTrailers) {
        syncTrailerMesh(tr);
      }
    };
    rebuildAllTrailers();

    // 3. Autonomous Mixed Traffic Rigs (26 vehicles across 3-lane highways & city roads)
    const trafficStates = createInitialTraffic();
    const trafficHandles: TrafficMeshHandle[] = trafficStates.map((tv) => {
      const h = buildTrafficVehicleMesh(tv.kind, tv.colorHex, shadowTex, tv.length);
      h.root.position.set(tv.x, 0, tv.z);
      h.root.rotation.y = tv.heading;
      scene.add(h.root);
      return h;
    });

    // 4. Animated 3D Pedestrians (36 people walking sidewalks, depot aprons & crosswalks)
    const pedestrians = createInitialPedestrians();
    const pedHandles: PedestrianMeshHandle[] = pedestrians.map((p) => {
      const h = buildPedestrianMesh(p, shadowTex);
      h.root.position.set(p.x, 0, p.z);
      h.root.rotation.y = p.heading;
      scene.add(h.root);
      return h;
    });

    // 5. Pooled Particle Ring Buffer
    const particlePool: ParticleSlot[] = Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      age: 0,
      maxAge: 0.7,
      scale: 0.2,
      isSpark: false,
    }));
    let particleCursor = 0;

    const particleGeo = new THREE.IcosahedronGeometry(0.25, 0);
    const particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.65 });
    const particleInst = new THREE.InstancedMesh(particleGeo, particleMat, PARTICLE_POOL_SIZE);
    particleInst.frustumCulled = false;
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      _dummyObj.position.set(0, -100, 0);
      _dummyObj.scale.setScalar(0.001);
      _dummyObj.updateMatrix();
      particleInst.setMatrixAt(i, _dummyObj.matrix);
      particleInst.setColorAt(i, _tempColor.setHex(0x94a3b8));
    }
    particleInst.instanceMatrix.needsUpdate = true;
    if (particleInst.instanceColor) particleInst.instanceColor.needsUpdate = true;
    scene.add(particleInst);

    const spawnParticles = (x: number, y: number, z: number, count: number, isSpark: boolean) => {
      for (let i = 0; i < count; i++) {
        const slot = particlePool[particleCursor];
        particleCursor = (particleCursor + 1) % PARTICLE_POOL_SIZE;
        slot.active = true;
        slot.x = x + (Math.random() - 0.5) * 0.6;
        slot.y = y + Math.random() * 0.4;
        slot.z = z + (Math.random() - 0.5) * 0.6;
        slot.vx = (Math.random() - 0.5) * (isSpark ? 7 : 1.6);
        slot.vy = isSpark ? 2 + Math.random() * 4 : 0.8 + Math.random() * 1.4;
        slot.vz = (Math.random() - 0.5) * (isSpark ? 7 : 1.6);
        slot.age = 0;
        slot.maxAge = isSpark ? 0.35 + Math.random() * 0.2 : 0.55 + Math.random() * 0.4;
        slot.scale = isSpark ? 0.35 : 0.55 + Math.random() * 0.45;
        slot.isSpark = isSpark;
      }
    };

    const audio = new ProceduralVehicleAudio();
    const raycaster = new THREE.Raycaster();

    const switchRig = (nextId: VehicleId) => {
      if (nextId === currentVehicleId) return;
      const prevX = playerState.x;
      const prevZ = playerState.z;
      const prevHeading = playerState.heading;
      const autoClutch = playerState.gearbox.autoClutch;
      const automaticTransmission = playerState.gearbox.automaticTransmission;
      const prevDist = playerState.distanceDrivenM;
      const prevDamage = playerState.damageCount;
      const wasOnFoot = Boolean(simRef.current?.onFoot);
      let spawn = { x: prevX, z: prevZ, heading: prevHeading };
      let reusedParkedRig = false;

      if (wasOnFoot) {
        parkedVehicleRigs.set(currentVehicleId, {
          rig: playerRig,
          lamps: signalLamps,
          x: prevX,
          z: prevZ,
          heading: prevHeading,
        });
        const parkedTarget = parkedVehicleRigs.get(nextId);
        if (parkedTarget) {
          scene.remove(parkedTarget.rig.root);
          playerRig = parkedTarget.rig;
          signalLamps = parkedTarget.lamps;
          spawn = { x: parkedTarget.x, z: parkedTarget.z, heading: parkedTarget.heading };
          parkedVehicleRigs.delete(nextId);
          reusedParkedRig = true;
        }
      } else if (phaseRef.current === 'title') {
        const oldSpot = garageSpots[currentVehicleId];
        playerRig.root.position.set(oldSpot.x, 0, oldSpot.z);
        playerRig.root.rotation.y = oldSpot.heading;
        parkedVehicleRigs.set(currentVehicleId, {
          rig: playerRig,
          lamps: signalLamps,
          ...oldSpot,
        });
        const parkedTarget = parkedVehicleRigs.get(nextId);
        if (parkedTarget) {
          scene.remove(parkedTarget.rig.root);
          playerRig = parkedTarget.rig;
          signalLamps = parkedTarget.lamps;
          parkedVehicleRigs.delete(nextId);
          reusedParkedRig = true;
        }
      } else {
        scene.remove(playerRig.root);
        signalLamps.dispose();
        const parkedTarget = parkedVehicleRigs.get(nextId);
        if (parkedTarget) {
          scene.remove(parkedTarget.rig.root);
          spawn = { x: parkedTarget.x, z: parkedTarget.z, heading: parkedTarget.heading };
          parkedTarget.lamps.dispose();
          parkedVehicleRigs.delete(nextId);
        }
      }

      // Leave any currently attached trailer safely parked on its landing gear when switching away from 8x4
      if (playerState.trailer && nextId !== 'auman_8x4') {
        playerState.trailer.attached = false;
      }
      const keepAttached = nextId === 'auman_8x4' ? playerState.trailer : null;
      currentVehicleId = nextId;

      playerState = createInitialVehicleState(
        VEHICLE_SPECS[nextId],
        spawn,
        autoClutch,
        Boolean(keepAttached),
        keepAttached,
      );
      playerState.engineOn = false;
      playerState.handbrake = true;
      playerState.gearbox.automaticTransmission = automaticTransmission;
      playerState.distanceDrivenM = prevDist;
      playerState.damageCount = prevDamage;
      if (!reusedParkedRig) {
        playerRig = buildPlayerVehicleRig(nextId, VEHICLE_SPECS[nextId], maxAniso, shadowTex);
        signalLamps = addSignalLamps(playerRig, VEHICLE_SPECS[nextId].width, VEHICLE_SPECS[nextId].length);
      }
      playerRig.root.position.set(playerState.x, 0, playerState.z);
      playerRig.root.rotation.y = playerState.heading;
      scene.add(playerRig.root);
      if (simRef.current) {
        simRef.current.vehicleId = nextId;
        simRef.current.playerState = playerState;
      }
    };

    simRef.current = {
      vehicleId: currentVehicleId,
      playerState,
      worldTrailers,
      syncTrailerMesh,
      rebuildAllTrailers,
      cameraMode: 'chase',
      baysCompleted: new Set<string>(),
      parkHoldTimer: 0,
      trailersDeliveredCount: 0,
      trailerNotice: null,
      trailerNoticeTimer: 0,
      shiftNotice: null,
      shiftNoticeTimer: 0,
      audio,
      switchRig,
      spawnParticles,
      hitstopTimer: 0,
      shakeTrauma: 0,
      orbitAngle: 0.62,
      snapCamera: false,
      onFoot: false,
      footX: playerState.x,
      footZ: playerState.z,
      footHeading: playerState.heading,
      walkPhase: 0,
      nearbyVehicleId: null,
    };

    if (selectedVehicleRef.current !== currentVehicleId) {
      switchRig(selectedVehicleRef.current);
    }

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // 6. Unified Keyboard, Drag & Wheel Input State
    const keysHeld = new Set<string>();
    const driveControls: Record<DriveControlKey, number> = {
      KeyW: 0,
      KeyS: 0,
      KeyA: 0,
      KeyD: 0,
      KeyC: 0,
    };
    driveControlsRef.current = driveControls;
    const driveControlKeys: DriveControlKey[] = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyC'];
    const clearHeldControls = () => {
      keysHeld.clear();
      keyboardClutchPressed.current = false;
      driveControlKeys.forEach((key) => {
        driveControls[key] = 0;
      });
    };
    let pointerNormX = 0;
    let pointerNormY = 0;
    let isDraggingOrbit = false;
    let lastPointerX = 0;
    let lastPointerY = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      const code = e.code;
      const curPhase = phaseRef.current;

      if (curPhase === 'title') {
        if (code === 'Enter' || code === 'Space') {
          e.preventDefault();
          audio.init();
          callbacksRef.current.onPhaseChange('playing');
          return;
        }
      }

      if (code === 'Escape' || code === 'KeyP') {
        if (curPhase === 'playing') {
          e.preventDefault();
          clearHeldControls();
          callbacksRef.current.onPhaseChange('paused');
          return;
        } else if (curPhase === 'paused') {
          e.preventDefault();
          callbacksRef.current.onPhaseChange('playing');
          return;
        }
      }

      if (curPhase !== 'playing') return;

      const sim = simRef.current!;
      const spec = VEHICLE_SPECS[sim.vehicleId];
      if (code === 'KeyF') {
        toggleVehicleMode();
        return;
      }
      if (sim.onFoot && !['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        return;
      }
      const shiftToGear = (gear: GearValue) => {
        if (sim.playerState.gearbox.automaticTransmission) {
          if (gear === 'R' || gear === 'N') {
            const res = applyAutomaticSelector(
              sim.playerState.gearbox,
              gear,
              sim.playerState.forwardSpeed,
              spec,
            );
            if (res.shifted) {
              sim.playerState.gearbox = res.next;
              audio.playGearShift();
            }
          }
          return;
        }
        if (!canShift()) {
          notifyClutchRequired();
          return;
        }
        const res = setDirectGear(sim.playerState.gearbox, gear, sim.playerState.forwardSpeed, spec);
        if (res.shifted) {
          sim.playerState.gearbox = res.next;
          audio.playGearShift();
        }
      };

      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(code)) {
        e.preventDefault();
      }

      if (!e.repeat) {
        audio.init();
        if (code === 'KeyE') {
          if (sim.playerState.gearbox.automaticTransmission) {
            keysHeld.add(code);
            return;
          }
          if (!canShift()) {
            notifyClutchRequired();
          } else {
            const res = shiftGearUp(sim.playerState.gearbox, sim.playerState.forwardSpeed, spec);
            if (res.shifted) {
              sim.playerState.gearbox = res.next;
              audio.playGearShift();
            }
          }
        } else if (code === 'KeyQ') {
          if (sim.playerState.gearbox.automaticTransmission) {
            keysHeld.add(code);
            return;
          }
          if (!canShift()) {
            notifyClutchRequired();
          } else {
            const res = shiftGearDown(sim.playerState.gearbox, sim.playerState.forwardSpeed, spec);
            if (res.shifted) {
              sim.playerState.gearbox = res.next;
              audio.playGearShift();
            }
          }
        } else if (code === 'KeyN') {
          shiftToGear('N');
        } else if (code === 'KeyR') {
          shiftToGear('R');
        } else if (code.startsWith('Digit')) {
          const n = Number(code.replace('Digit', ''));
          if (n >= 1 && n <= 6) {
            shiftToGear(n as GearValue);
          }
        } else if (code === 'Space') {
          sim.playerState.handbrake = !sim.playerState.handbrake;
          if (spec.hasAirBrakes) audio.playAirBrakeHiss();
        } else if (code === 'KeyK') {
          sim.playerState.gearbox.autoClutch = !sim.playerState.gearbox.autoClutch;
        } else if (code === 'KeyV') {
          const idx = CAMERA_MODES.indexOf(sim.cameraMode);
          sim.cameraMode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
        } else if (code === 'KeyL') {
          sim.playerState.headlightsOn = !sim.playerState.headlightsOn;
          sim.playerState.roofLightsOn = sim.playerState.headlightsOn;
        } else if (code === 'KeyT') {
          const res = toggleWorldTrailerCoupling(sim.playerState, spec, sim.worldTrailers, PARKING_BAYS);
          sim.trailerNotice = res.message;
          sim.trailerNoticeTimer = 3.6;
          if (res.changed) {
            audio.playAirBrakeHiss();
            if (res.droppedInBay) {
              sim.trailersDeliveredCount += 1;
              sim.baysCompleted.add(res.droppedInBay.id);
              audio.playParkLockChime();
            }
          }
        } else if (code === 'KeyH') {
          audio.playHorn(spec.category !== 'car');
        } else if (code === 'KeyZ') {
          sim.playerState.turnSignal = sim.playerState.turnSignal === 'left' ? 'off' : 'left';
        } else if (code === 'KeyX') {
          sim.playerState.turnSignal = sim.playerState.turnSignal === 'right' ? 'off' : 'right';
        } else if (code === 'KeyB') {
          sim.playerState.turnSignal = sim.playerState.turnSignal === 'hazard' ? 'off' : 'hazard';
        } else if (code === 'KeyM') {
          const muted = !audio.isMuted();
          audio.setMuted(muted);
          callbacksRef.current.onMuteChange(muted);
        } else if (code === 'Tab') {
          toggleVehicleMode();
        } else if (code === 'KeyI') {
          toggleEngine();
        }
      }

      keysHeld.add(code);
      if (code === 'KeyC' || code === 'ShiftLeft' || code === 'ShiftRight') {
        keyboardClutchPressed.current = true;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      keysHeld.delete(e.code);
      keyboardClutchPressed.current =
        keysHeld.has('KeyC') || keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight');
    };

    const handleClearHeld = () => {
      clearHeldControls();
      isDraggingOrbit = false;
    };

    const handlePointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        pointerNormX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNormY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      }
      if (isDraggingOrbit && simRef.current) {
        const dx = e.clientX - lastPointerX;
        const dy = e.clientY - lastPointerY;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        if (simRef.current.cameraMode === 'custom') {
          const cur = customCamRef.current;
          const nextCam: CustomCameraSettings = {
            ...cur,
            yawDeg: Math.round(((cur.yawDeg - dx * 0.45 + 540) % 360) - 180),
            height: Number(Math.max(1.2, Math.min(16, cur.height + dy * 0.03)).toFixed(1)),
          };
          customCamRef.current = nextCam;
          callbacksRef.current.onCustomCameraChange(nextCam);
        } else {
          simRef.current.orbitAngle -= dx * 0.007;
        }
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (phaseRef.current === 'playing') {
        isDraggingOrbit = true;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
      }
    };

    const handlePointerUp = () => {
      isDraggingOrbit = false;
    };

    const handleWheel = (e: WheelEvent) => {
      if (phaseRef.current !== 'playing' || !simRef.current) return;
      if (simRef.current.cameraMode === 'custom') {
        e.preventDefault();
        const cur = customCamRef.current;
        const nextCam: CustomCameraSettings = {
          ...cur,
          distance: Number(Math.max(5.5, Math.min(34, cur.distance + e.deltaY * 0.012)).toFixed(1)),
        };
        customCamRef.current = nextCam;
        callbacksRef.current.onCustomCameraChange(nextCam);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleClearHeld);
    document.addEventListener('visibilitychange', handleClearHeld);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    camera.position.set(-7.8, 3.5, 6.0);
    camera.lookAt(-29.8, 1.9, -12.0);

    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let hudEmitAccumulator = 0;
    let exhaustTimer = 0;
    let titleCamTimer = 0;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const rawDt = (now - lastTime) / 1000;
      lastTime = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

      const sim = simRef.current!;
      const spec = VEHICLE_SPECS[sim.vehicleId];
      const curPhase = phaseRef.current;
      world.updateTrafficSignals(now / 1000);
      world.updateClouds(dt);
      const environment = environmentRef.current;
      const environmentKey = `${environment.timeOfDay}:${environment.weather}`;
      if (environmentKey !== activeEnvironment) {
        world.updateEnvironment(environment.timeOfDay, environment.weather);
        weatherEffects.setWeather(environment.weather);
        activeEnvironment = environmentKey;
      }
      const wipersActive = environment.weather === 'rain' || environment.weather === 'storm';
      playerRig.wiperPivots?.forEach((pivot, index) => {
        pivot.rotation.z = wipersActive ? Math.sin(now * 0.006 + index * Math.PI) * 0.52 : -0.48;
      });

      if (sim.trailerNoticeTimer > 0) {
        sim.trailerNoticeTimer = Math.max(0, sim.trailerNoticeTimer - dt);
        if (sim.trailerNoticeTimer === 0) sim.trailerNotice = null;
      }
      if (sim.shiftNoticeTimer > 0) {
        sim.shiftNoticeTimer = Math.max(0, sim.shiftNoticeTimer - dt);
        if (sim.shiftNoticeTimer === 0) sim.shiftNotice = null;
      }

      playerState = sim.playerState;
      world.updateShadowTarget(playerState.x, playerState.z);
      playerRig.root.position.set(playerState.x, 0, playerState.z);
      playerRig.root.rotation.y = playerState.heading;

      // Sync ALL persistent world trailers (coupled + parked in bays!)
      for (let i = 0; i < sim.worldTrailers.length; i++) {
        const tr = sim.worldTrailers[i];
        const rig = trailerRigs.get(tr.id);
        if (!rig) continue;
        rig.root.position.set(tr.x, 0, tr.z);
        rig.root.rotation.y = tr.heading;
        const targetGearY = tr.attached ? 0.42 : 0.0;
        rig.landingGearGroup.position.y +=
          (targetGearY - rig.landingGearGroup.position.y) * Math.min(1, 10 * dt);
        for (let w = 0; w < rig.wheelMeshes.length; w++) {
          rig.wheelMeshes[w].rotation.x = tr.wheelSpinAngle;
        }
        rig.brakeLightMat.emissiveIntensity =
          curPhase === 'playing' && tr.attached && playerState.braking ? 2.8 : 0.45;
        rig.reverseLightMat.emissiveIntensity =
          curPhase === 'playing' && tr.attached && playerState.gearbox.gear === 'R' ? 2.2 : 0.0;
      }

      // Update Traffic AI & Animated Pedestrians in Title & Playing
      if (curPhase === 'title' || curPhase === 'playing') {
        const activePlayer = curPhase === 'playing' ? playerState : null;
        stepTrafficAI(trafficStates, activePlayer, dt, undefined, now / 1000);
        for (let i = 0; i < trafficStates.length; i++) {
          const ts = trafficStates[i];
          const th = trafficHandles[i];
          th.root.position.set(ts.x, 0, ts.z);
          th.root.rotation.y = ts.heading;
          th.brakeMat.emissiveIntensity = ts.braking ? 2.2 : 0.45;
          const beaconSide = Math.floor(now / 180) % 2;
          th.emergencyLights.forEach((material, index) => {
            material.emissiveIntensity = index === beaconSide ? 3.2 : 0.18;
          });
          for (let w = 0; w < th.wheels.length; w++) {
            th.wheels[w].rotation.x = ts.wheelSpin;
          }
        }

        stepPedestrians(pedestrians, activePlayer, trafficStates, dt);
        for (let i = 0; i < pedestrians.length; i++) {
          const p = pedestrians[i];
          const ph = pedHandles[i];
          ph.root.position.set(p.x, 0, p.z);
          ph.root.rotation.y = p.heading;
          const swing = Math.sin(p.walkPhase) * 0.55;
          ph.leftLeg.rotation.x = swing;
          ph.rightLeg.rotation.x = -swing;
          ph.leftArm.rotation.x = -swing * 0.72;
          ph.rightArm.rotation.x = swing * 0.72;
        }
      }

      if (curPhase === 'playing') {
        if (sim.onFoot) {
          const turn = Math.max(driveControls.KeyA, keysHeld.has('KeyA') || keysHeld.has('ArrowLeft') ? 1 : 0) -
            Math.max(driveControls.KeyD, keysHeld.has('KeyD') || keysHeld.has('ArrowRight') ? 1 : 0);
          const direction = Math.max(driveControls.KeyW, keysHeld.has('KeyW') || keysHeld.has('ArrowUp') ? 1 : 0) -
            Math.max(driveControls.KeyS, keysHeld.has('KeyS') || keysHeld.has('ArrowDown') ? 1 : 0);
          sim.footHeading += turn * 2.25 * dt;
          const walkSpeed = direction * 3.2;
          const nextX = sim.footX + Math.sin(sim.footHeading) * walkSpeed * dt;
          const nextZ = sim.footZ + Math.cos(sim.footHeading) * walkSpeed * dt;
          const blocked = WORLD_COLLIDERS.some(
            (collider) =>
              Math.abs(nextX - collider.x) < collider.halfW + 0.35 &&
              Math.abs(nextZ - collider.z) < collider.halfD + 0.35,
          );
          if (!blocked && Math.abs(nextX) < 330 && Math.abs(nextZ) < 330) {
            sim.footX = nextX;
            sim.footZ = nextZ;
          }
          sim.walkPhase += Math.abs(walkSpeed) * dt * 3.4;
          avatarState.x = sim.footX;
          avatarState.z = sim.footZ;
          avatarState.heading = sim.footHeading;
          playerAvatar.root.visible = true;
          playerAvatar.root.position.set(sim.footX, 0, sim.footZ);
          playerAvatar.root.rotation.y = sim.footHeading;
          const swing = Math.sin(sim.walkPhase) * Math.min(0.55, Math.abs(walkSpeed) * 0.17);
          playerAvatar.leftLeg.rotation.x = swing;
          playerAvatar.rightLeg.rotation.x = -swing;
          playerAvatar.leftArm.rotation.x = -swing * 0.72;
          playerAvatar.rightArm.rotation.x = swing * 0.72;
        } else if (sim.hitstopTimer > 0) {
          playerAvatar.root.visible = false;
          sim.hitstopTimer = Math.max(0, sim.hitstopTimer - dt);
        } else {
          playerAvatar.root.visible = false;
          const throttle = Math.max(
            driveControls.KeyW,
            keysHeld.has('KeyW') || keysHeld.has('ArrowUp') ? 1 : 0,
          );
          const brake = Math.max(
            driveControls.KeyS,
            keysHeld.has('KeyS') || keysHeld.has('ArrowDown') ? 1 : 0,
          );
          const steerLeft = Math.max(
            driveControls.KeyA,
            keysHeld.has('KeyA') || keysHeld.has('ArrowLeft') ? 1 : 0,
          );
          const steerRight = Math.max(
            driveControls.KeyD,
            keysHeld.has('KeyD') || keysHeld.has('ArrowRight') ? 1 : 0,
          );
          const clutch = Math.max(
            driveControls.KeyC,
            keysHeld.has('KeyC') || keysHeld.has('ShiftLeft') || keysHeld.has('ShiftRight') ? 1 : 0,
          );

          const inputs: ControlInputs = {
            throttle,
            brake,
            steer: steerLeft - steerRight,
            clutch,
            handbrake: playerState.handbrake,
          };

          const prevSpeed = Math.abs(playerState.forwardSpeed);
          const { collisionImpulse } = stepVehiclePhysics(
            playerState,
            spec,
            inputs,
            dt,
            undefined,
            trafficStates,
            sim.worldTrailers,
          );

          if (collisionImpulse > 2.2) {
            sim.shakeTrauma = Math.min(1, sim.shakeTrauma + Math.min(0.85, collisionImpulse * 0.09));
            sim.hitstopTimer = collisionImpulse > 6 ? 0.045 : 0;
            audio.playCollision(collisionImpulse);
            spawnParticles(
              playerState.x + Math.sin(playerState.heading) * (spec.length * 0.45),
              0.9,
              playerState.z + Math.cos(playerState.heading) * (spec.length * 0.45),
              12,
              true,
            );
          } else if (prevSpeed > 5 && brake > 0.5 && spec.hasAirBrakes && Math.random() < 0.02) {
            audio.playAirBrakeHiss();
          }

          exhaustTimer += dt;
          if (exhaustTimer > 0.14 && (throttle > 0.3 || Math.abs(playerState.forwardSpeed) > 6)) {
            exhaustTimer = 0;
            spawnParticles(
              playerState.x - Math.sin(playerState.heading) * (spec.length * 0.4),
              0.35,
              playerState.z - Math.cos(playerState.heading) * (spec.length * 0.4),
              1,
              false,
            );
          }
        }

        audio.updateEngine(
          playerState.gearbox.rpm,
          spec.idleRpm,
          spec.maxRpm,
          spec.enginePitchBaseHz,
          playerState.throttleInput,
          playerState.gearbox.stalled,
          spec.category !== 'car',
          playerState.engineOn,
        );

        playerRig.root.position.set(playerState.x, 0, playerState.z);
        playerRig.root.rotation.y = playerState.heading;
        playerRig.bodyGroup.rotation.x = playerState.pitch;
        playerRig.bodyGroup.rotation.z = playerState.roll;

        for (let i = 0; i < playerRig.steerPivots.length; i++) {
          playerRig.steerPivots[i].rotation.y = playerState.steerAngle * playerRig.steerRatios[i];
        }
        for (let i = 0; i < playerRig.wheelMeshes.length; i++) {
          playerRig.wheelMeshes[i].rotation.x = playerState.wheelSpinAngle;
        }

        playerRig.brakeLightMat.emissiveIntensity = playerState.braking ? 2.8 : 0.65;
        playerRig.headlightMat.emissiveIntensity = playerState.headlightsOn ? 2.5 : 0.25;
        const signalLit = Math.floor(now / 420) % 2 === 0;
        signalLamps.left.emissiveIntensity =
          signalLit && (playerState.turnSignal === 'left' || playerState.turnSignal === 'hazard') ? 3.2 : 0.08;
        signalLamps.right.emissiveIntensity =
          signalLit && (playerState.turnSignal === 'right' || playerState.turnSignal === 'hazard') ? 3.2 : 0.08;
        if (playerRig.roofLightMat) {
          playerRig.roofLightMat.emissiveIntensity = playerState.roofLightsOn ? 2.4 : 0.2;
        }
        if (playerRig.reverseLightMat) {
          playerRig.reverseLightMat.emissiveIntensity = playerState.gearbox.gear === 'R' ? 2.2 : 0.0;
        }

        const parkingStatus = evaluateParkingStatus(playerState, spec, PARKING_BAYS);
        if (sim.onFoot) {
          let closestId: VehicleId | null = null;
          let closestDistance = 7;
          const activeDistance = Math.hypot(sim.footX - playerState.x, sim.footZ - playerState.z);
          if (activeDistance < closestDistance) {
            closestId = sim.vehicleId;
            closestDistance = activeDistance;
          }
          for (const [id, parked] of parkedVehicleRigs) {
            const distance = Math.hypot(sim.footX - parked.x, sim.footZ - parked.z);
            if (distance < closestDistance) {
              closestId = id;
              closestDistance = distance;
            }
          }
          sim.nearbyVehicleId = closestId;
        } else {
          sim.nearbyVehicleId = null;
        }
        world.bayVisuals.forEach((bv, id) => {
          const isNearest = parkingStatus.nearestBay?.id === id;
          if (isNearest && parkingStatus.isParkedCleanly) {
            bv.frameMat.color.setHex(0x4ade80);
            bv.frameMat.emissive.setHex(0x22c55e);
            bv.frameMat.emissiveIntensity = 2.4;
          } else if (isNearest && parkingStatus.isInside) {
            bv.frameMat.color.setHex(0xfbbf24);
            bv.frameMat.emissive.setHex(0xf59e0b);
            bv.frameMat.emissiveIntensity = 2.0;
          } else {
            bv.frameMat.color.setHex(0x38bdf8);
            bv.frameMat.emissive.setHex(0x0284c7);
            bv.frameMat.emissiveIntensity = 1.25;
          }
        });

        if (parkingStatus.isParkedCleanly && parkingStatus.nearestBay) {
          sim.parkHoldTimer += dt;
          if (sim.parkHoldTimer > 0.65 && !sim.baysCompleted.has(parkingStatus.nearestBay.id)) {
            sim.baysCompleted.add(parkingStatus.nearestBay.id);
            audio.playParkLockChime();
            callbacksRef.current.onBayCompleted(parkingStatus.nearestBay.id, parkingStatus.nearestBay.name);
          }
        } else {
          sim.parkHoldTimer = 0;
        }

        // Camera Modes: Chase, Cab, Top, Orbit, and Custom View
        const sinH = Math.sin(playerState.heading);
        const cosH = Math.cos(playerState.heading);
        const hasAttachedTrailer = Boolean(playerState.trailer && playerState.trailer.attached);

        const camLerp = (alpha: number) => (sim.snapCamera ? 1 : alpha);

        if (sim.onFoot) {
          _camDesired.set(
            sim.footX - Math.sin(sim.footHeading) * 7.5,
            4.0,
            sim.footZ - Math.cos(sim.footHeading) * 7.5,
          );
          _camLook.set(
            sim.footX + Math.sin(sim.footHeading) * 1.8,
            1.25,
            sim.footZ + Math.cos(sim.footHeading) * 1.8,
          );
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-7 * dt)));
          camera.lookAt(_camLook);
        } else if (sim.cameraMode === 'cab') {
          const off = spec.cabViewOffset;
          const worldX = playerState.x + off.x * -cosH + off.z * sinH;
          const worldZ = playerState.z + off.x * sinH + off.z * cosH;
          _camDesired.set(worldX, off.y, worldZ);
          _camLook.set(worldX + sinH * 18, off.y - 0.55, worldZ + cosH * 18);
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-24 * dt)));
          camera.lookAt(_camLook);
        } else if (sim.cameraMode === 'top') {
          const backShift = hasAttachedTrailer ? 7.5 : 4;
          const topHeight = hasAttachedTrailer ? 32 : 24;
          _camDesired.set(playerState.x - sinH * backShift, topHeight, playerState.z - cosH * backShift);
          _camLook.set(
            playerState.x - sinH * (hasAttachedTrailer ? 4 : 0),
            0.5,
            playerState.z - cosH * (hasAttachedTrailer ? 4 : 0),
          );
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-8 * dt)));
          camera.lookAt(_camLook);
        } else if (sim.cameraMode === 'orbit') {
          if (!isDraggingOrbit) sim.orbitAngle += dt * 0.16;
          const dist = (spec.chaseDistance + (hasAttachedTrailer ? 6.5 : 0)) * 1.05;
          const focusX = playerState.x - sinH * (hasAttachedTrailer ? 3.2 : 0);
          const focusZ = playerState.z - cosH * (hasAttachedTrailer ? 3.2 : 0);
          _camDesired.set(
            focusX + Math.sin(sim.orbitAngle) * dist,
            spec.chaseHeight * (hasAttachedTrailer ? 1.15 : 0.9),
            focusZ + Math.cos(sim.orbitAngle) * dist,
          );
          _camLook.set(focusX, 1.85, focusZ);
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-9 * dt)));
          camera.lookAt(_camLook);
        } else if (sim.cameraMode === 'custom') {
          const cfg = customCamRef.current;
          const relAngle = playerState.heading + (cfg.yawDeg * Math.PI) / 180;
          const focusX = playerState.x - sinH * (hasAttachedTrailer ? 2.4 : 0);
          const focusZ = playerState.z - cosH * (hasAttachedTrailer ? 2.4 : 0);
          _camDesired.set(
            focusX - Math.sin(relAngle) * cfg.distance,
            cfg.height,
            focusZ - Math.cos(relAngle) * cfg.distance,
          );
          _rayOrigin.set(focusX, 2.0, focusZ);
          _rayDir.copy(_camDesired).sub(_rayOrigin);
          const rayLen = _rayDir.length();
          if (rayLen > 0.1) {
            _rayDir.divideScalar(rayLen);
            raycaster.set(_rayOrigin, _rayDir);
            raycaster.far = rayLen;
            const hits = raycaster.intersectObjects(world.collidableMeshes, false);
            if (hits.length > 0 && hits[0].distance > 2.2) {
              _camDesired.copy(_rayOrigin).addScaledVector(_rayDir, hits[0].distance - 0.65);
            }
          }
          _camLook.set(focusX, cfg.lookHeight, focusZ);
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-9.5 * dt)));
          camera.lookAt(_camLook);
        } else {
          const speedBoost = Math.min(3.5, Math.abs(playerState.forwardSpeed) * 0.12);
          const trailerExtra = hasAttachedTrailer ? 9.6 : 0;
          const dist = spec.chaseDistance + trailerExtra + speedBoost;
          const height = spec.chaseHeight + (hasAttachedTrailer ? 3.2 : 0);
          _camDesired.set(
            playerState.x - sinH * dist,
            height,
            playerState.z - cosH * dist,
          );
          _rayOrigin.set(playerState.x, 2.0, playerState.z);
          _rayDir.copy(_camDesired).sub(_rayOrigin);
          const rayLen = _rayDir.length();
          if (rayLen > 0.1) {
            _rayDir.divideScalar(rayLen);
            raycaster.set(_rayOrigin, _rayDir);
            raycaster.far = rayLen;
            const hits = raycaster.intersectObjects(world.collidableMeshes, false);
            if (hits.length > 0 && hits[0].distance > 2.2) {
              _camDesired.copy(_rayOrigin).addScaledVector(_rayDir, hits[0].distance - 0.65);
            }
          }

          const lookForward = hasAttachedTrailer ? 2.8 : 4.5;
          _camLook.set(playerState.x + sinH * lookForward, 1.8, playerState.z + cosH * lookForward);
          camera.position.lerp(_camDesired, camLerp(1 - Math.exp(-8.5 * dt)));
          camera.lookAt(_camLook);
        }
        sim.snapCamera = false;

        if (sim.shakeTrauma > 0.005) {
          const shake = sim.shakeTrauma * sim.shakeTrauma * 0.35;
          camera.position.x += (Math.random() - 0.5) * shake;
          camera.position.y += (Math.random() - 0.5) * shake * 0.7;
          sim.shakeTrauma = Math.max(0, sim.shakeTrauma - dt * 2.4);
        }

        hudEmitAccumulator += dt;
        if (hudEmitAccumulator >= 0.08) {
          hudEmitAccumulator = 0;
          const nearbyTr =
            !hasAttachedTrailer && spec.id === 'auman_8x4'
              ? findNearbyHookableTrailer(playerState, sim.worldTrailers)
              : null;
          const activeTr = playerState.trailer;
          callbacksRef.current.onHudUpdate({
            speedKmh: Math.round(Math.abs(playerState.forwardSpeed) * 3.6),
            rpm: Math.round(playerState.gearbox.rpm),
            redlineRpm: spec.redlineRpm,
            maxRpm: spec.maxRpm,
            gear: playerState.gearbox.gear,
            clutch: playerState.gearbox.clutch,
            stalled: playerState.gearbox.stalled,
            engineOn: playerState.engineOn,
            turnSignal: playerState.turnSignal,
            timeOfDay: environmentRef.current.timeOfDay,
            weather: environmentRef.current.weather,
            autoClutch: playerState.gearbox.autoClutch,
            automaticTransmission: playerState.gearbox.automaticTransmission,
            handbrake: playerState.handbrake,
            braking: playerState.braking,
            headlightsOn: playerState.headlightsOn,
            roofLightsOn: playerState.roofLightsOn,
            trailerAttached: hasAttachedTrailer,
            trailerSupported: spec.id === 'auman_8x4',
            activeTrailerName: activeTr ? activeTr.name : null,
            activeTrailerVariant: activeTr ? activeTr.variant : 'container',
            activeTrailerLivery: activeTr ? activeTr.livery : 'auman_silver',
            nearbyHookableTrailer: nearbyTr ? nearbyTr.name : null,
            trailerActionNotice: sim.trailerNotice,
            shiftNotice: sim.shiftNotice,
            trailersDeliveredCount: sim.trailersDeliveredCount,
            vehicleId: sim.vehicleId,
            vehicleName: spec.name,
            zoneName: getZoneName(playerState.x, playerState.z),
            distanceKm: Number((playerState.distanceDrivenM / 1000).toFixed(2)),
            collisions: playerState.damageCount,
            baysCompleted: Array.from(sim.baysCompleted),
            parking: parkingStatus,
            cameraMode: sim.cameraMode,
            playerX: sim.onFoot ? sim.footX : playerState.x,
            playerZ: sim.onFoot ? sim.footZ : playerState.z,
            playerHeading: sim.onFoot ? sim.footHeading : playerState.heading,
            onFoot: sim.onFoot,
            nearbyVehicleName: sim.nearbyVehicleId ? VEHICLE_SPECS[sim.nearbyVehicleId].name : null,
            trafficDots: trafficStates.map((t) => ({ x: t.x, z: t.z, kind: t.kind })),
            trailerDots: sim.worldTrailers.map((tr) => ({ x: tr.x, z: tr.z, attached: tr.attached })),
          });
        }
      } else if (curPhase === 'title') {
        audio.updateEngine(spec.idleRpm, spec.idleRpm, spec.maxRpm, spec.enginePitchBaseHz, 0, false, true, false);
        titleCamTimer += dt;
        const sway = Math.sin(titleCamTimer * 0.35) * 0.65;
        _camDesired.set(
          -7.8 + pointerNormX * 0.9 + sway,
          3.5 - pointerNormY * 0.25,
          6.0 + sway * 0.45,
        );
        _camLook.set(-29.8, 1.9, -12.0);
        camera.position.lerp(_camDesired, 1 - Math.exp(-4.5 * dt));
        camera.lookAt(_camLook);
      } else {
        audio.updateEngine(0, spec.idleRpm, spec.maxRpm, spec.enginePitchBaseHz, 0, true, true, false);
      }

      let dirtyParticles = false;
      for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
        const p = particlePool[i];
        if (!p.active) continue;
        dirtyParticles = true;
        p.age += dt;
        if (p.age >= p.maxAge) {
          p.active = false;
          _dummyObj.position.set(0, -100, 0);
          _dummyObj.scale.setScalar(0.001);
          _dummyObj.updateMatrix();
          particleInst.setMatrixAt(i, _dummyObj.matrix);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.isSpark) p.vy -= 12 * dt;
        const lifeT = p.age / p.maxAge;
        const s = p.isSpark ? p.scale * (1 - lifeT) : p.scale * (0.6 + lifeT * 1.4);
        _dummyObj.position.set(p.x, p.y, p.z);
        _dummyObj.scale.setScalar(Math.max(0.01, s));
        _dummyObj.updateMatrix();
        particleInst.setMatrixAt(i, _dummyObj.matrix);
        particleInst.setColorAt(i, _tempColor.setHex(p.isSpark ? 0xfbbf24 : 0x94a3b8));
      }
      if (dirtyParticles) {
        particleInst.instanceMatrix.needsUpdate = true;
        if (particleInst.instanceColor) particleInst.instanceColor.needsUpdate = true;
      }

      weatherEffects.update(dt, playerState.x, playerState.z);
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    if (isSoftwareGl) {
      renderer.render(scene, camera);
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      driveControlsRef.current = null;
      clearHeldControls();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleClearHeld);
      document.removeEventListener('visibilitychange', handleClearHeld);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('wheel', handleWheel);
      window.removeEventListener('pointerup', handlePointerUp);
      audio.dispose();
      world.dispose();
      weatherEffects.dispose();
      shadowTex.dispose();
      envRT.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={mountRef}
      data-testid="webgl-viewport"
      className="fixed inset-0 w-full h-full overflow-hidden bg-[#151e30]"
    />
  );
});
