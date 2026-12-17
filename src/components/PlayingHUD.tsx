import { useEffect, useRef, useState } from 'react';
import type {
  AutomaticGearSelector,
  CameraMode,
  CustomCameraSettings,
  DriveControlKey,
  GearValue,
  HudSnapshot,
  MobileSteeringMode,
  TrailerLivery,
  TrailerVariant,
  TimeOfDay,
  TurnSignal,
  Weather,
} from '../sim/types';
import { PARKING_BAYS } from '../sim/worldData';

interface PlayingHUDProps {
  hud: HudSnapshot;
  timeOfDay: TimeOfDay;
  weather: Weather;
  muted: boolean;
  customCamera: CustomCameraSettings;
  onCustomCameraChange: (next: CustomCameraSettings) => void;
  onSetCameraMode: (mode: CameraMode) => void;
  onSetGear: (gear: GearValue) => boolean;
  onSetAutomaticSelector: (selector: AutomaticGearSelector) => void;
  onDriveControl: (key: DriveControlKey, amount: number) => void;
  mobileSteeringMode: MobileSteeringMode;
  onMobileSteeringModeChange: (mode: MobileSteeringMode) => void;
  onToggleHandbrake: () => void;
  onToggleAutoClutch: () => void;
  onToggleAutomaticTransmission: () => void;
  onToggleEngine: () => void;
  onSetTurnSignal: (signal: TurnSignal) => void;
  onSetTimeOfDay: (timeOfDay: TimeOfDay) => void;
  onSetWeather: (weather: Weather) => void;
  onToggleLights: () => void;
  onToggleTrailer: () => void;
  onCustomizeTrailer: (variant: TrailerVariant, livery: TrailerLivery) => void;
  onCycleCamera: () => void;
  onToggleVehicleMode: () => void;
  onTeleportBay: (bayId: string) => void;
  onResetVehicle: () => void;
  onHonk: () => void;
  onToggleMute: () => void;
  onPause: () => void;
}

const CAMERA_LABELS: Record<CameraMode, string> = {
  chase: 'CHASE',
  cab: 'CAB VIEW',
  top: 'OVERHEAD',
  orbit: 'ORBIT',
  custom: 'CUSTOM',
};

const CUSTOM_CAM_PRESETS: Array<{ label: string; settings: CustomCameraSettings }> = [
  { label: '3/4 Hero', settings: { distance: 15.5, height: 5.2, yawDeg: 34, lookHeight: 1.8 } },
  { label: 'Dock Mirror', settings: { distance: 11.5, height: 4.2, yawDeg: 148, lookHeight: 1.6 } },
  { label: 'Highway', settings: { distance: 22.0, height: 8.0, yawDeg: 10, lookHeight: 1.8 } },
  { label: 'Wheel Cam', settings: { distance: 6.5, height: 1.4, yawDeg: 128, lookHeight: 1.0 } },
];

const TRAILER_VARIANTS: Array<{ id: TrailerVariant; label: string }> = [
  { id: 'container', label: 'Container' },
  { id: 'tanker', label: 'Tanker' },
  { id: 'flatbed', label: 'Flatbed' },
];

const TRAILER_LIVERIES: Array<{ id: TrailerLivery; label: string; swatch: string }> = [
  { id: 'auman_silver', label: 'Silver', swatch: '#94a3b8' },
  { id: 'ocean_blue', label: 'Blue', swatch: '#2563eb' },
  { id: 'crimson_haul', label: 'Crimson', swatch: '#dc2626' },
  { id: 'amber_chrome', label: 'Amber', swatch: '#d97706' },
];

export function PlayingHUD({
  hud,
  timeOfDay,
  weather,
  muted,
  customCamera,
  onCustomCameraChange,
  onSetCameraMode,
  onSetGear,
  onSetAutomaticSelector,
  onDriveControl,
  mobileSteeringMode,
  onMobileSteeringModeChange,
  onToggleHandbrake,
  onToggleAutoClutch,
  onToggleAutomaticTransmission,
  onToggleEngine,
  onSetTurnSignal,
  onSetTimeOfDay,
  onSetWeather,
  onToggleLights,
  onToggleTrailer,
  onCustomizeTrailer,
  onCycleCamera,
  onToggleVehicleMode,
  onTeleportBay,
  onResetVehicle,
  onHonk,
  onToggleMute,
  onPause,
}: PlayingHUDProps) {
  const [openMenu, setOpenMenu] = useState<'bays' | 'trailer' | null>(null);
  const [pickedVariant, setPickedVariant] = useState<TrailerVariant>(hud.activeTrailerVariant);
  const [pickedLivery, setPickedLivery] = useState<TrailerLivery>(hud.activeTrailerLivery);
  const [showSteeringSettings, setShowSteeringSettings] = useState(false);
  const [showCustomViewTuner, setShowCustomViewTuner] = useState(false);
  const [tiltStatus, setTiltStatus] = useState('');
  const [wheelTurn, setWheelTurn] = useState(0);
  const previousSpeedKmh = useRef(hud.speedKmh);
  const [pedalValues, setPedalValues] = useState<Record<DriveControlKey, number>>({
    KeyW: 0,
    KeyS: 0,
    KeyA: 0,
    KeyD: 0,
    KeyC: 0,
  });
  const pickedVariantRef = useRef<TrailerVariant>(hud.activeTrailerVariant);
  const pickedLiveryRef = useRef<TrailerLivery>(hud.activeTrailerLivery);
  const activePointers = useRef(new Map<number, DriveControlKey>());
  const steeringWheelPointer = useRef<number | null>(null);
  const tiltNeutral = useRef<number | null>(null);

  useEffect(() => {
    setShowCustomViewTuner(hud.cameraMode === 'custom');
  }, [hud.cameraMode]);

  useEffect(() => {
    if (
      hud.cameraMode === 'custom' &&
      previousSpeedKmh.current === 0 &&
      hud.speedKmh > 0
    ) {
      setShowCustomViewTuner(false);
    }
    previousSpeedKmh.current = hud.speedKmh;
  }, [hud.cameraMode, hud.speedKmh]);

  const updateAnalogControl = (key: DriveControlKey, event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.height === 0) return;
    const amount = Math.max(0, Math.min(1, (rect.bottom - event.clientY) / rect.height));
    onDriveControl(key, amount);
    setPedalValues((current) => ({ ...current, [key]: amount }));
  };

  const startAnalogControl = (key: DriveControlKey, event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointers.current.set(event.pointerId, key);
    updateAnalogControl(key, event);
  };

  const releasePointerControl = (event: React.PointerEvent<HTMLButtonElement>) => {
    const key = activePointers.current.get(event.pointerId);
    if (!key) return;
    activePointers.current.delete(event.pointerId);
    onDriveControl(key, 0);
    setPedalValues((current) => ({ ...current, [key]: 0 }));
  };

  const startSteering = (key: 'KeyA' | 'KeyD', event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointers.current.set(event.pointerId, key);
    onDriveControl(key, 1);
  };

  const updateWheelSteering = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (steeringWheelPointer.current !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const amount = Math.max(-1, Math.min(1, (rect.left + rect.width / 2 - event.clientX) / (rect.width / 2)));
    onDriveControl('KeyA', Math.max(0, amount));
    onDriveControl('KeyD', Math.max(0, -amount));
    setWheelTurn(amount);
  };

  const releaseWheelSteering = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (steeringWheelPointer.current !== event.pointerId) return;
    steeringWheelPointer.current = null;
    onDriveControl('KeyA', 0);
    onDriveControl('KeyD', 0);
    setWheelTurn(0);
  };

  const selectSteeringMode = async (mode: MobileSteeringMode) => {
    if (mode !== 'tilt') {
      onMobileSteeringModeChange(mode);
      setTiltStatus('');
      setWheelTurn(0);
      return;
    }

    if (!window.isSecureContext || !('DeviceOrientationEvent' in window)) {
      setTiltStatus('Tilt steering needs a supported motion sensor and a secure HTTPS connection.');
      return;
    }

    try {
      const sensor = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (sensor.requestPermission && (await sensor.requestPermission()) !== 'granted') {
        setTiltStatus('Motion sensor permission was not granted. Choose another steering mode or allow sensor access.');
        return;
      }

      onMobileSteeringModeChange('tilt');
      setWheelTurn(0);
      setTiltStatus('Tilt enabled. Hold the phone comfortably, then lean left or right.');
    } catch (error) {
      const details = error instanceof Error ? ` ${error.message}` : '';
      setTiltStatus(`Could not enable tilt steering.${details}`);
    }
  };

  useEffect(() => {
    tiltNeutral.current = null;
    let handleOrientation: ((event: DeviceOrientationEvent) => void) | null = null;
    if (mobileSteeringMode === 'tilt') {
      handleOrientation = (event) => {
        const angle = screen.orientation?.angle ?? 0;
        const sensorAngle = angle === 90 || angle === 270 ? event.beta : event.gamma;
        if (sensorAngle === null) return;
        if (tiltNeutral.current === null) {
          tiltNeutral.current = sensorAngle;
          return;
        }

        const direction = angle === 90 || angle === 180 ? 1 : -1;
        const amount = Math.max(-1, Math.min(1, ((sensorAngle - tiltNeutral.current) * direction) / 25));
        onDriveControl('KeyA', Math.max(0, amount));
        onDriveControl('KeyD', Math.max(0, -amount));
        setWheelTurn(amount);
      };
      window.addEventListener('deviceorientation', handleOrientation);
    }

    return () => {
      if (handleOrientation) window.removeEventListener('deviceorientation', handleOrientation);
      onDriveControl('KeyA', 0);
      onDriveControl('KeyD', 0);
      activePointers.current.forEach((key, pointerId) => {
        if (key === 'KeyA' || key === 'KeyD') activePointers.current.delete(pointerId);
      });
      steeringWheelPointer.current = null;
      tiltNeutral.current = null;
    };
  }, [mobileSteeringMode, onDriveControl]);

  useEffect(() => {
    return () => {
      new Set(activePointers.current.values()).forEach((key) => onDriveControl(key, 0));
      activePointers.current.clear();
    };
  }, [onDriveControl]);

  const renderPedal = (key: 'KeyW' | 'KeyS' | 'KeyC', label: string) => (
    <button
      key={key}
      type="button"
      aria-label={`${label} pedal`}
      className="touch-driving-button mobile-analog-pedal"
      onPointerDown={(event) => startAnalogControl(key, event)}
      onPointerMove={(event) => {
        if (activePointers.current.has(event.pointerId)) updateAnalogControl(key, event);
      }}
      onPointerUp={releasePointerControl}
      onPointerCancel={releasePointerControl}
      onLostPointerCapture={releasePointerControl}
    >
      <span className="mobile-pedal-fill" style={{ transform: `scaleY(${pedalValues[key]})` }} />
      <span className="relative z-10">{label}</span>
    </button>
  );

  const rpmRatio = Math.max(0, Math.min(1, hud.rpm / Math.max(1, hud.maxRpm)));
  const isRedline = hud.rpm >= hud.redlineRpm;
  const arcLen = 176;
  const rpmStrokeOffset = arcLen * (1 - rpmRatio);

  const { parking } = hud;
  const showParkingPanel = parking.distanceM < 30 && parking.nearestBay !== null;

  // Map the expanded world bounds to [6, 114] minimap SVG space.
  const toMini = (val: number) => 60 + (val / 340) * 54;
  const playerDeg = (hud.playerHeading * 180) / Math.PI;

  return (
    <div className="game-hud fixed inset-0 z-10 pointer-events-none flex flex-col justify-between p-4 select-none">
      {(hud.onFoot || hud.speedKmh === 0) && (
        <div className="pointer-events-auto fixed bottom-20 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5">
          <button
            type="button"
            disabled={hud.onFoot && !hud.nearbyVehicleName}
            onClick={onToggleVehicleMode}
            className="rounded border border-cyan-300/70 bg-slate-950/90 px-4 py-2 text-xs font-extrabold uppercase tracking-wider text-white shadow-lg disabled:opacity-60"
          >
            {hud.onFoot
              ? hud.nearbyVehicleName
                ? `Enter ${hud.nearbyVehicleName}`
                : 'Walk near a vehicle'
              : 'Exit vehicle'}
            <span className="ml-2 text-cyan-300">[F]</span>
          </button>
          {hud.onFoot && (
            <>
              <span className="rounded bg-slate-950/80 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-200">
                WASD to walk · F to enter
              </span>
              <div className="grid grid-cols-3 gap-1 lg:hidden">
                {([
                  ['KeyW', '↑', 'Forward'],
                  ['KeyA', '←', 'Turn left'],
                  ['KeyS', '↓', 'Back'],
                  ['KeyD', '→', 'Turn right'],
                ] as const).map(([key, label, name]) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={name}
                    className={`h-10 w-12 rounded border border-slate-600 bg-slate-950/85 text-lg font-bold text-white touch-none ${key === 'KeyW' ? 'col-start-2' : ''}`}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.currentTarget.setPointerCapture(event.pointerId);
                      onDriveControl(key, 1);
                    }}
                    onPointerUp={() => onDriveControl(key, 0)}
                    onPointerCancel={() => onDriveControl(key, 0)}
                    onLostPointerCapture={() => onDriveControl(key, 0)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {/* TOP-CENTER HOOK / DELIVERY NOTIFICATION */}
      {(hud.nearbyHookableTrailer || hud.trailerActionNotice || hud.shiftNotice) && (
        <div className="fixed top-[108px] left-1/2 -translate-x-1/2 pointer-events-none z-20">
          <div
            data-testid="hud-trailer-notice"
            className={`px-4 py-1.5 rounded border text-xs font-extrabold uppercase tracking-[0.14em] shadow-lg ${
              hud.shiftNotice
                ? 'bg-amber-950/95 border-amber-400 text-amber-200'
                : hud.nearbyHookableTrailer
                ? 'bg-emerald-950/95 border-emerald-400 text-emerald-200'
                : 'bg-[#0c1320]/95 border-sky-400 text-sky-200'
            }`}
          >
            {hud.shiftNotice ||
              (hud.nearbyHookableTrailer
                ? `Kingpin Aligned — Press [T] to Hook ${hud.nearbyHookableTrailer}`
                : hud.trailerActionNotice)}
          </div>
        </div>
      )}

      {/* TOP PERIMETER ROW */}
      <div className="hud-top-row flex items-start justify-between gap-4">
        {/* Top-Left: Expanded district minimap + Zone + Fleet + Custom Trailer Switcher */}
        <div className="pointer-events-auto flex items-start gap-3">
          <div className="w-[126px] h-[126px] rounded bg-[#0c1320]/90 border border-slate-700/90 shadow-[0_6px_20px_rgba(0,0,0,0.65)] p-1 shrink-0">
            <svg viewBox="0 0 120 120" className="w-full h-full" aria-label="District Minimap">
              <rect x="0" y="0" width="120" height="120" rx="4" fill="#0f172a" />
              {/* City express ring (±184) */}
              <rect
                x={toMini(-184)}
                y={toMini(-184)}
                width={toMini(184) - toMini(-184)}
                height={toMini(184) - toMini(-184)}
                fill="none"
                stroke="#334155"
                strokeWidth="3.2"
              />
              {/* Secondary Arterials */}
              <line x1={toMini(-184)} y1={toMini(-84)} x2={toMini(184)} y2={toMini(-84)} stroke="#334155" strokeWidth="2.4" />
              <line x1={toMini(-184)} y1={toMini(118)} x2={toMini(184)} y2={toMini(118)} stroke="#334155" strokeWidth="2.4" />
              <line x1={toMini(-104)} y1={toMini(-184)} x2={toMini(-104)} y2={toMini(184)} stroke="#334155" strokeWidth="2.4" />
              {/* Narrow Old-Quarter Alleys */}
              <line x1={toMini(96)} y1={toMini(-184)} x2={toMini(96)} y2={toMini(50)} stroke="#334155" strokeWidth="1.6" />
              <line x1={toMini(134)} y1={toMini(-184)} x2={toMini(134)} y2={toMini(50)} stroke="#334155" strokeWidth="1.6" />
              <line x1={toMini(32)} y1={toMini(-34)} x2={toMini(184)} y2={toMini(-34)} stroke="#334155" strokeWidth="1.6" />

              {/* Grand N-S 3-Lane Dual Highway (X = +32) */}
              <line x1={toMini(32)} y1={toMini(-188)} x2={toMini(32)} y2={toMini(188)} stroke="#64748b" strokeWidth="6.2" />
              <line x1={toMini(32)} y1={toMini(-188)} x2={toMini(32)} y2={toMini(188)} stroke="#f59e0b" strokeWidth="0.7" />
              {/* Grand E-W 3-Lane Expressway (Z = +50) */}
              <line x1={toMini(-188)} y1={toMini(50)} x2={toMini(188)} y2={toMini(50)} stroke="#64748b" strokeWidth="6.2" />
              <line x1={toMini(-188)} y1={toMini(50)} x2={toMini(188)} y2={toMini(50)} stroke="#f59e0b" strokeWidth="0.7" />
              {/* East gravel circuit and access spur */}
              <line x1={toMini(235)} y1={toMini(-215)} x2={toMini(235)} y2={toMini(215)} stroke="#b9a784" strokeWidth="1.8" />
              <line x1={toMini(305)} y1={toMini(-215)} x2={toMini(305)} y2={toMini(215)} stroke="#b9a784" strokeWidth="1.8" />
              <line x1={toMini(235)} y1={toMini(-215)} x2={toMini(305)} y2={toMini(-215)} stroke="#b9a784" strokeWidth="1.8" />
              <line x1={toMini(235)} y1={toMini(215)} x2={toMini(305)} y2={toMini(215)} stroke="#b9a784" strokeWidth="1.8" />
              <line x1={toMini(184)} y1={toMini(0)} x2={toMini(235)} y2={toMini(0)} stroke="#b9a784" strokeWidth="1.8" />
              {[-142, 0, 142].map((z) => (
                <rect
                  key={`homestead_${z}`}
                  x={toMini(270) - 1.4}
                  y={toMini(z) - 1.4}
                  width="2.8"
                  height="2.8"
                  fill="#fbbf24"
                  stroke="#422006"
                  strokeWidth="0.7"
                />
              ))}

              {/* Parking & Freight Bays */}
              {PARKING_BAYS.map((b) => {
                const done = hud.baysCompleted.includes(b.id);
                return (
                  <circle
                    key={b.id}
                    cx={toMini(b.x)}
                    cy={toMini(b.z)}
                    r="2.4"
                    fill={done ? '#22c55e' : '#38bdf8'}
                  />
                );
              })}

              {/* Parked Trailer Markers (Amber Squares) */}
              {hud.trailerDots.map((tr, i) =>
                tr.attached ? null : (
                  <rect
                    key={`tr_${i}`}
                    x={toMini(tr.x) - 1.8}
                    y={toMini(tr.z) - 1.8}
                    width="3.6"
                    height="3.6"
                    fill="#f59e0b"
                    stroke="#0f172a"
                    strokeWidth="0.5"
                  />
                ),
              )}

              {/* Traffic Vehicle Dots */}
              {hud.trafficDots.map((t, i) => (
                <circle
                  key={i}
                  cx={toMini(t.x)}
                  cy={toMini(t.z)}
                  r={t.kind === 'city_bus' || t.kind === 'semi_tractor' || t.kind === 'fire_engine' ? 1.9 : 1.3}
                  fill={
                    t.kind === 'police'
                      ? '#3b82f6'
                      : t.kind === 'ambulance'
                        ? '#ef4444'
                        : t.kind === 'fire_engine'
                          ? '#f97316'
                          : t.kind === 'city_bus'
                            ? '#60a5fa'
                            : t.kind === 'semi_tractor' || t.kind === 'box_truck'
                              ? '#f59e0b'
                              : '#cbd5e1'
                  }
                />
              ))}

              {/* Player Arrow */}
              <g transform={`translate(${toMini(hud.playerX)}, ${toMini(hud.playerZ)}) rotate(${-playerDeg + 180})`}>
                <polygon points="0,-4.5 3.4,3.8 0,2 -3.4,3.8" fill="#38bdf8" stroke="#ffffff" strokeWidth="0.8" />
              </g>
            </svg>
          </div>

          {/* Zone, Fleet & Trailer Controls */}
          <div className="flex flex-col gap-1.5">
            <div className="bg-[#0c1320]/90 border border-slate-700/90 rounded px-3 py-1.5 shadow-[0_4px_16px_rgba(0,0,0,0.6)]">
              <div className="text-[10px] tracking-[0.2em] uppercase text-[#7dd3fc] font-bold">
                {hud.zoneName}
              </div>
              <div className="text-xs font-extrabold tracking-wider text-slate-100 mt-0.5 flex items-center gap-2">
                <span>{hud.vehicleName}</span>
                <span className="text-[10px] font-semibold text-slate-400 tabular-nums">
                  {hud.distanceKm.toFixed(2)} KM
                </span>
                {hud.activeTrailerName && (
                  <span className="text-[10px] font-bold text-sky-300 truncate max-w-[160px]">
                    · {hud.activeTrailerName}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setOpenMenu((v) => (v === 'bays' ? null : 'bays'));
                }}
                className="px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider border bg-[#0c1320]/85 border-amber-500/60 text-amber-300 hover:border-amber-400 cursor-pointer"
              >
                Bays {hud.baysCompleted.length}/{PARKING_BAYS.length}
              </button>

              {hud.trailerSupported && (
                <>
                  <button
                    type="button"
                    tabIndex={-1}
                    data-testid="hud-trailer-btn"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onToggleTrailer();
                    }}
                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider border cursor-pointer transition-colors ${
                      hud.nearbyHookableTrailer
                        ? 'bg-emerald-900/90 border-emerald-400 text-emerald-100'
                        : hud.trailerAttached
                          ? 'bg-sky-950/90 border-sky-400 text-sky-200'
                          : 'bg-[#0c1320]/85 border-amber-500/70 text-amber-300 hover:border-amber-400'
                    }`}
                  >
                    {hud.nearbyHookableTrailer
                      ? 'Hook Trailer [T]'
                      : hud.trailerAttached
                        ? 'Drop Trailer [T]'
                        : 'Hook Trailer [T]'}
                  </button>

                  <button
                    type="button"
                    tabIndex={-1}
                    data-testid="hud-custom-trailer-btn"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setOpenMenu((v) => (v === 'trailer' ? null : 'trailer'));
                    }}
                    className={`px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider border cursor-pointer ${
                      openMenu === 'trailer'
                        ? 'bg-sky-700 border-sky-300 text-white'
                        : 'bg-[#0c1320]/85 border-slate-600 text-slate-200 hover:border-sky-400'
                    }`}
                  >
                    Custom Trailer
                  </button>
                </>
              )}
            </div>

            {openMenu === 'bays' && (
              <div className="bg-[#0c1320]/95 border border-slate-700 rounded p-2 flex flex-col gap-1 w-72 shadow-xl">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold px-1 flex justify-between">
                  <span>Freight Bays &amp; Docks</span>
                  <span className="text-emerald-400">{hud.trailersDeliveredCount} Delivered</span>
                </div>
                {PARKING_BAYS.map((bay) => {
                  const done = hud.baysCompleted.includes(bay.id);
                  return (
                    <button
                      key={bay.id}
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        setOpenMenu(null);
                        onTeleportBay(bay.id);
                      }}
                      className="text-left px-2 py-1.5 rounded text-xs bg-slate-800/80 hover:bg-slate-700 text-slate-100 flex items-center justify-between cursor-pointer"
                    >
                      <span className="truncate">{bay.name}</span>
                      <span className={`text-[10px] font-bold ${done ? 'text-emerald-400' : 'text-sky-400'}`}>
                        {done ? 'DONE' : bay.difficulty}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {openMenu === 'trailer' && (
              <div
                data-testid="custom-trailer-panel"
                className="bg-[#0c1320]/95 border border-sky-500/60 rounded p-2.5 flex flex-col gap-2 w-72 shadow-xl"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wider text-sky-300 font-bold">
                    Custom Trailer Builder
                  </span>
                  <span className="text-[9px] text-slate-400 uppercase">
                    {hud.trailerAttached ? 'Live Coupled' : 'Stages in Bay #1'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {TRAILER_VARIANTS.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        pickedVariantRef.current = v.id;
                        setPickedVariant(v.id);
                        onCustomizeTrailer(v.id, pickedLiveryRef.current);
                      }}
                      className={`px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider border cursor-pointer ${
                        pickedVariant === v.id
                          ? 'bg-[#0284c7] border-sky-300 text-white'
                          : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  {TRAILER_LIVERIES.map((liv) => (
                    <button
                      key={liv.id}
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        pickedLiveryRef.current = liv.id;
                        setPickedLivery(liv.id);
                        onCustomizeTrailer(pickedVariantRef.current, liv.id);
                      }}
                      className={`flex-1 py-1 px-1.5 rounded text-[10px] font-bold uppercase border flex items-center justify-center gap-1 cursor-pointer ${
                        pickedLivery === liv.id
                          ? 'bg-slate-700 border-sky-400 text-white'
                          : 'bg-slate-900 border-slate-700 text-slate-300'
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: liv.swatch }} />
                      {liv.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Top-Right: Compact Utility Icon Cluster + Custom View Tuner */}
        <div className="pointer-events-auto flex flex-col items-end gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Mobile steering settings"
              aria-expanded={showSteeringSettings}
              onClick={() => setShowSteeringSettings((open) => !open)}
              className="mobile-control-settings-trigger w-9 h-9 rounded border border-slate-700/90 bg-[#0c1320]/90 text-slate-200"
            >
              <svg viewBox="0 0 24 24" className="mx-auto h-5 w-5 fill-none stroke-current" strokeWidth="2">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 1.7-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V20h-2.4v-.2a1.7 1.7 0 0 0-1.03-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06-1.7-1.7.06-.06A1.7 1.7 0 0 0 8.46 15a1.7 1.7 0 0 0-1.56-1.03H6v-2.4h.9a1.7 1.7 0 0 0 1.56-1.03 1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.7-1.7.06.06a1.7 1.7 0 0 0 1.88.34A1.7 1.7 0 0 0 12.73 5.7V5h2.4v.7a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06 1.7 1.7-.06.06A1.7 1.7 0 0 0 19.4 10.5 1.7 1.7 0 0 0 20.96 11.5h.2v2.4h-.2A1.7 1.7 0 0 0 19.4 15z" />
              </svg>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-testid="hud-camera-btn"
              aria-label={`Camera: ${CAMERA_LABELS[hud.cameraMode]}`}
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleCamera();
              }}
              className="h-9 px-2.5 rounded bg-[#0c1320]/90 border border-slate-700/90 text-slate-200 hover:border-sky-400 flex items-center gap-1.5 text-[11px] font-bold tracking-wider uppercase cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                <path d="M23 7l-7 5 7 5V7z" />
                <rect x="1" y="5" width="15" height="14" rx="2" />
              </svg>
              <span>{CAMERA_LABELS[hud.cameraMode]} [V]</span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              data-testid="hud-custom-view-btn"
              aria-label="Custom View Camera"
              aria-expanded={hud.cameraMode === 'custom' && showCustomViewTuner}
              onClick={(e) => {
                e.currentTarget.blur();
                if (hud.cameraMode !== 'custom') {
                  setShowCustomViewTuner(true);
                  onSetCameraMode('custom');
                } else if (showCustomViewTuner) {
                  setShowCustomViewTuner(false);
                  onSetCameraMode('chase');
                } else {
                  setShowCustomViewTuner(true);
                }
              }}
              className={`h-9 px-2.5 rounded border text-[11px] font-bold tracking-wider uppercase cursor-pointer ${
                hud.cameraMode === 'custom'
                  ? 'bg-[#0284c7] border-sky-300 text-white'
                  : 'bg-[#0c1320]/90 border-slate-700/90 text-slate-300 hover:border-sky-400'
              }`}
            >
              Custom View
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Toggle Headlights [L]"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleLights();
              }}
              className={`w-9 h-9 rounded border flex items-center justify-center cursor-pointer ${
                hud.headlightsOn
                  ? 'bg-sky-950/90 border-sky-400 text-sky-300'
                  : 'bg-[#0c1320]/90 border-slate-700 text-slate-400'
              }`}
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Air Horn [H]"
              onClick={(e) => {
                e.currentTarget.blur();
                onHonk();
              }}
              className="w-9 h-9 rounded bg-[#0c1320]/90 border border-slate-700/90 text-slate-200 hover:border-amber-400 flex items-center justify-center cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              </svg>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label={muted ? 'Unmute Audio [M]' : 'Mute Audio [M]'}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute();
              }}
              className={`w-9 h-9 rounded border flex items-center justify-center cursor-pointer ${
                muted
                  ? 'bg-[#0c1320]/90 border-rose-500/70 text-rose-400'
                  : 'bg-[#0c1320]/90 border-slate-700/90 text-slate-200 hover:border-sky-400'
              }`}
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                {muted ? (
                  <path d="M23 9l-6 6M17 9l6 6" />
                ) : (
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                )}
              </svg>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Reset Vehicle to Depot"
              onClick={(e) => {
                e.currentTarget.blur();
                onResetVehicle();
              }}
              className="w-9 h-9 rounded bg-[#0c1320]/90 border border-slate-700/90 text-slate-200 hover:border-amber-400 flex items-center justify-center cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </button>

            <button
              type="button"
              tabIndex={-1}
              aria-label="Pause Simulation [Esc]"
              onClick={(e) => {
                e.currentTarget.blur();
                onPause();
              }}
              className="w-9 h-9 rounded bg-[#0c1320]/90 border border-slate-700/90 text-slate-200 hover:border-sky-400 flex items-center justify-center cursor-pointer"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            </button>
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5">
            <div className="flex overflow-hidden rounded border border-slate-700 bg-[#0c1320]/90">
              {(['day', 'night'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={timeOfDay === value}
                  onClick={() => onSetTimeOfDay(value)}
                  className={`px-2 py-1 text-[9px] font-extrabold uppercase ${timeOfDay === value ? 'bg-sky-700 text-white' : 'text-slate-300'}`}
                >
                  {value}
                </button>
              ))}
            </div>
            <select
              aria-label="Weather"
              value={weather}
              onChange={(event) => onSetWeather(event.target.value as Weather)}
              className="h-7 max-w-[92px] rounded border border-slate-700 bg-[#0c1320]/95 px-1.5 text-[9px] font-bold uppercase text-slate-200"
            >
              <option value="clear">Clear</option>
              <option value="rain">Rain</option>
              <option value="fog">Fog</option>
              <option value="snow">Snow</option>
              <option value="storm">Storm</option>
            </select>
          </div>

          {/* Custom View Camera Controls (appears only when Custom View is active!) */}
          {hud.cameraMode === 'custom' && showCustomViewTuner && (
            <div
              data-testid="custom-view-panel"
              className="w-64 bg-[#0c1320]/92 border border-sky-500/60 rounded p-2.5 shadow-xl flex flex-col gap-2 text-xs text-slate-200"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-sky-300">
                  Custom View Tuner
                </span>
                <span className="text-[9px] text-slate-400">Drag / Wheel</span>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {CUSTOM_CAM_PRESETS.map((pr) => (
                  <button
                    key={pr.label}
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onCustomCameraChange(pr.settings);
                    }}
                    className="px-2 py-1 rounded bg-slate-800/85 hover:bg-slate-700 border border-slate-700 text-[10px] font-bold uppercase tracking-wider text-slate-200 cursor-pointer"
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
              <label className="flex flex-col gap-0.5 text-[10px] text-slate-300 font-semibold">
                <div className="flex justify-between">
                  <span>Distance</span>
                  <span className="tabular-nums text-sky-300">{customCamera.distance.toFixed(1)}m</span>
                </div>
                <input
                  type="range"
                  min={5.5}
                  max={34}
                  step={0.5}
                  value={customCamera.distance}
                  onChange={(e) =>
                    onCustomCameraChange({ ...customCamera, distance: Number(e.target.value) })
                  }
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-slate-300 font-semibold">
                <div className="flex justify-between">
                  <span>Height</span>
                  <span className="tabular-nums text-sky-300">{customCamera.height.toFixed(1)}m</span>
                </div>
                <input
                  type="range"
                  min={1.2}
                  max={16}
                  step={0.2}
                  value={customCamera.height}
                  onChange={(e) =>
                    onCustomCameraChange({ ...customCamera, height: Number(e.target.value) })
                  }
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10px] text-slate-300 font-semibold">
                <div className="flex justify-between">
                  <span>Angle</span>
                  <span className="tabular-nums text-sky-300">{customCamera.yawDeg}°</span>
                </div>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={2}
                  value={customCamera.yawDeg}
                  onChange={(e) =>
                    onCustomCameraChange({ ...customCamera, yawDeg: Number(e.target.value) })
                  }
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>
            </div>
          )}
        </div>
      </div>

      {showSteeringSettings && (
        <div
          className="mobile-steering-settings pointer-events-auto"
          role="group"
          aria-label="Steering control settings"
          data-testid="mobile-steering-settings"
        >
          <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[0.16em] text-sky-300">
            Steering control
          </div>
          {([
            { mode: 'wheel', label: 'Steering wheel', detail: 'Drag the wheel left or right.' },
            { mode: 'arrows', label: 'Arrow buttons', detail: 'Hold the left/right arrows.' },
            { mode: 'tilt', label: 'Tilt phone', detail: 'Lean your phone to steer.' },
          ] as const).map(({ mode, label, detail }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={mobileSteeringMode === mode}
              onClick={() => void selectSteeringMode(mode)}
              className={`mobile-steering-option ${
                mobileSteeringMode === mode ? 'is-selected' : ''
              }`}
            >
              <span className="font-bold">{label}</span>
              <span className="text-[10px] text-slate-400">{detail}</span>
            </button>
          ))}
          {tiltStatus && (
            <p role="status" className="mt-2 text-[10px] leading-relaxed text-amber-200">
              {tiltStatus}
            </p>
          )}
        </div>
      )}

      {/* HIGH-VISIBILITY CONTROL LEGEND */}
      <div className="desktop-control-legend pointer-events-none fixed bottom-28 left-1/2 -translate-x-1/2 z-20">
        <div className="rounded-full border border-sky-400/40 bg-slate-950/75 px-4 py-2 text-center text-[10px] md:text-xs font-extrabold tracking-[0.16em] text-white uppercase shadow-[0_12px_28px_rgba(2,6,23,0.7)] backdrop-blur-sm">
          W/S Throttle · A/D Steer · Q/E Shift · C Clutch · Space Handbrake · T Trailer · V Camera · F Exit/Enter · Esc Pause
        </div>
      </div>

      <div className="mobile-transmission-panel pointer-events-auto" role="group" aria-label="Mobile transmission">
        <button
          type="button"
          aria-pressed={hud.automaticTransmission}
          onClick={onToggleAutomaticTransmission}
          className={`mobile-transmission-mode ${hud.automaticTransmission ? 'is-selected' : ''}`}
        >
          {hud.automaticTransmission ? 'AUTO' : 'MANUAL'}
        </button>
        {hud.automaticTransmission ? (
          <div className="mobile-transmission-options">
            {(['D', 'R', 'N'] as const).map((selector) => (
              <button
                type="button"
                key={selector}
                aria-pressed={hud.gear === selector || (selector === 'D' && typeof hud.gear === 'number')}
                onClick={() => onSetAutomaticSelector(selector)}
                className={`mobile-transmission-option ${hud.gear === selector || (selector === 'D' && typeof hud.gear === 'number') ? 'is-selected' : ''}`}
              >
                {selector}
              </button>
            ))}
          </div>
        ) : (
          <ManualGearShifter
            gear={hud.gear}
            onSetGear={onSetGear}
            className="mobile-h-pattern"
          />
        )}
      </div>

      <div className="touch-driving-controls fixed inset-x-0 bottom-2 z-30 items-end justify-between px-3 pointer-events-none">
        <div className="flex gap-2 pointer-events-auto">
          {renderPedal('KeyC', 'CLUTCH')}
          {mobileSteeringMode === 'wheel' && (
            <button
              type="button"
              aria-label="Steering wheel, drag to steer"
              className="touch-driving-button mobile-steering-wheel"
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                steeringWheelPointer.current = event.pointerId;
                updateWheelSteering(event);
              }}
              onPointerMove={updateWheelSteering}
              onPointerUp={releaseWheelSteering}
              onPointerCancel={releaseWheelSteering}
              onLostPointerCapture={releaseWheelSteering}
            >
              <svg
                viewBox="0 0 100 100"
                className="mobile-steering-wheel-art"
                style={{ transform: `rotate(${-wheelTurn * 135}deg)` }}
                aria-hidden="true"
              >
                <circle cx="50" cy="50" r="39" fill="none" stroke="currentColor" strokeWidth="8" />
                <circle cx="50" cy="50" r="8" fill="currentColor" />
                <path d="M50 50 50 14M50 50 20 66M50 50 80 66" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
              </svg>
              <span className="mobile-steering-wheel-caption">STEER</span>
            </button>
          )}
          {mobileSteeringMode === 'arrows' && (
            ([
              { code: 'KeyA', label: 'LEFT', icon: '◀' },
              { code: 'KeyD', label: 'RIGHT', icon: '▶' },
            ] as const).map(({ code, label, icon }) => (
              <button
                key={code}
                type="button"
                aria-label={`Steer ${label.toLowerCase()}`}
                className="touch-driving-button mobile-steering-button"
                onPointerDown={(event) => startSteering(code, event)}
                onPointerUp={releasePointerControl}
                onPointerCancel={releasePointerControl}
                onLostPointerCapture={releasePointerControl}
              >
                {icon}
              </button>
            ))
          )}
          {mobileSteeringMode === 'tilt' && (
            <div
              className="mobile-tilt-indicator"
              aria-label="Tilt steering enabled"
              style={{ transform: `rotate(${wheelTurn * 10}deg)` }}
            >
              TILT STEERING
            </div>
          )}
        </div>
        <div className="mobile-pedals pointer-events-auto">
          {renderPedal('KeyS', 'BRAKE')}
          {renderPedal('KeyW', 'GAS')}
        </div>
      </div>

      {/* BOTTOM PERIMETER ROW */}
      <div className="game-hud-bottom flex items-end justify-between gap-4">
        {/* Bottom-Left: Speedometer, RPM & Clutch */}
        <div className="hud-speed-panel pointer-events-auto bg-[#0c1320]/90 border border-slate-700/90 rounded-lg px-4 py-3 shadow-[0_8px_26px_rgba(0,0,0,0.7)] flex items-center gap-4">
          <div className="relative w-[112px] h-[86px] flex items-center justify-center">
            <svg viewBox="0 0 120 92" className="w-full h-full">
              <path
                d="M 16 78 A 48 48 0 1 1 104 78"
                fill="none"
                stroke="#1e293b"
                strokeWidth="9"
                strokeLinecap="round"
              />
              <path
                d="M 96 34 A 48 48 0 0 1 104 78"
                fill="none"
                stroke="#7f1d1d"
                strokeWidth="9"
                strokeLinecap="round"
              />
              <path
                d="M 16 78 A 48 48 0 1 1 104 78"
                fill="none"
                stroke={isRedline ? '#ef4444' : '#38bdf8'}
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={arcLen}
                strokeDashoffset={rpmStrokeOffset}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center pt-3">
              <span
                data-testid="hud-speed"
                className="text-3xl font-black text-white tabular-nums leading-none tracking-tight"
              >
                {hud.speedKmh}
              </span>
              <span className="text-[9px] uppercase tracking-[0.2em] text-slate-400 font-bold mt-0.5">
                KM/H
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 min-w-[118px]">
            <div className="flex items-baseline justify-between">
              <span className="text-[10px] uppercase tracking-[0.18em] text-slate-400 font-bold">RPM</span>
              <span
                data-testid="hud-rpm"
                className={`text-sm font-extrabold tabular-nums ${isRedline ? 'text-rose-400' : 'text-sky-300'}`}
              >
                {hud.rpm}
              </span>
            </div>

            <div className="flex flex-col gap-0.5">
              <div className="flex justify-between text-[9px] uppercase tracking-wider text-slate-400 font-semibold">
                <span>CLUTCH [C]</span>
                <span>{Math.round(hud.clutch * 100)}%</span>
              </div>
              <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-75"
                  style={{ width: `${Math.round(hud.clutch * 100)}%` }}
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5 pt-0.5">
              <button
                type="button"
                aria-label="Left turn signal [Z]"
                aria-pressed={hud.turnSignal === 'left'}
                onClick={() => onSetTurnSignal(hud.turnSignal === 'left' ? 'off' : 'left')}
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold border cursor-pointer ${hud.turnSignal === 'left' || hud.turnSignal === 'hazard' ? 'bg-amber-500 text-slate-950 border-amber-300' : 'bg-slate-800/80 text-slate-300 border-slate-700'}`}
              >
                ← [Z]
              </button>
              <button
                type="button"
                aria-label="Right turn signal [X]"
                aria-pressed={hud.turnSignal === 'right'}
                onClick={() => onSetTurnSignal(hud.turnSignal === 'right' ? 'off' : 'right')}
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold border cursor-pointer ${hud.turnSignal === 'right' || hud.turnSignal === 'hazard' ? 'bg-amber-500 text-slate-950 border-amber-300' : 'bg-slate-800/80 text-slate-300 border-slate-700'}`}
              >
                → [X]
              </button>
              <button
                type="button"
                aria-label="Hazard lights [B]"
                aria-pressed={hud.turnSignal === 'hazard'}
                onClick={() => onSetTurnSignal(hud.turnSignal === 'hazard' ? 'off' : 'hazard')}
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold border cursor-pointer ${hud.turnSignal === 'hazard' ? 'bg-amber-500 text-slate-950 border-amber-300' : 'bg-slate-800/80 text-slate-300 border-slate-700'}`}
              >
                HAZ [B]
              </button>
              <button
                type="button"
                aria-label={hud.engineOn ? 'Stop engine [I]' : 'Start engine [I]'}
                aria-pressed={hud.engineOn}
                onClick={onToggleEngine}
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider border cursor-pointer ${
                  hud.engineOn
                    ? 'bg-emerald-950/90 border-emerald-500 text-emerald-300'
                    : 'bg-rose-950/90 border-rose-500 text-rose-300'
                }`}
              >
                {hud.engineOn ? 'ENGINE ON [I]' : 'START ENGINE [I]'}
              </button>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleHandbrake();
                }}
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider border cursor-pointer ${
                  hud.handbrake
                    ? 'bg-rose-950/90 border-rose-500 text-rose-300'
                    : 'bg-slate-800/80 border-slate-700 text-slate-400'
                }`}
              >
                PARK [SPACE]
              </button>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleAutoClutch();
                }}
                className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border bg-slate-800/80 border-slate-700 text-slate-300 hover:border-sky-400 cursor-pointer"
              >
                {hud.autoClutch ? 'AUTO-CLUTCH' : 'FULL CLUTCH'}
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-pressed={hud.automaticTransmission}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleAutomaticTransmission();
                }}
                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border cursor-pointer ${
                  hud.automaticTransmission
                    ? 'bg-sky-950/90 border-sky-500 text-sky-300'
                    : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:border-sky-400'
                }`}
              >
                {hud.automaticTransmission ? 'AUTO GEAR' : 'MANUAL GEAR'}
              </button>
            </div>

            {hud.stalled && (
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400">
                STALLED · PRESS [I] OR [C]
              </div>
            )}
          </div>
        </div>

        {/* Bottom-Center: Parking & Freight Bay Proximity */}
        {showParkingPanel && parking.nearestBay && (
          <div className="hud-parking-panel pointer-events-none bg-[#0c1320]/92 border border-sky-500/60 rounded-lg px-4 py-2.5 shadow-xl flex flex-col items-center gap-1 min-w-[260px]">
            <div className="flex items-center justify-between w-full gap-4">
              <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-sky-300">
                {parking.nearestBay.name}
              </span>
              <span
                className={`text-xs font-extrabold tabular-nums ${
                  parking.isParkedCleanly
                    ? 'text-emerald-400'
                    : parking.isInside
                      ? 'text-amber-300'
                      : 'text-slate-200'
                }`}
              >
                {parking.alignmentPct}% ALIGN
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-800 rounded overflow-hidden">
              <div
                className={`h-full transition-all duration-100 ${
                  parking.isParkedCleanly ? 'bg-emerald-400' : parking.isInside ? 'bg-amber-400' : 'bg-sky-400'
                }`}
                style={{ width: `${parking.alignmentPct}%` }}
              />
            </div>
            <div className="text-[10px] text-slate-300 tracking-wide">
              {parking.isParkedCleanly
                ? hud.trailerAttached
                  ? 'LOCKED CLEANLY — PRESS [T] TO DROP TRAILER OR HOLD'
                  : 'LOCKED CLEANLY — HOLD POSITION'
                : parking.isInside
                  ? hud.trailerAttached
                    ? 'INSIDE BAY — PRESS [T] TO DROP TRAILER OR BRAKE'
                    : 'INSIDE BAY — ENGAGE PARK [SPACE] OR BRAKE'
                  : parking.nearestBay.hint}
            </div>
          </div>
        )}

        {/* Bottom-Right: Manual Gearbox */}
        <div className="desktop-gear-selector pointer-events-auto bg-[#0c1320]/90 border border-slate-700/90 rounded-lg px-3.5 py-2.5 shadow-[0_8px_26px_rgba(0,0,0,0.7)] flex items-center gap-3">
          <div className="flex flex-col items-center justify-center min-w-[46px]">
            <span className="text-[9px] uppercase tracking-[0.2em] text-slate-400 font-bold">GEAR</span>
            <span
              data-testid="hud-gear"
              className={`text-4xl font-black tabular-nums leading-none mt-0.5 ${
                hud.gear === 'R'
                  ? 'text-amber-400'
                  : hud.gear === 'N'
                    ? 'text-slate-300'
                    : 'text-[#38bdf8]'
              }`}
            >
              {hud.automaticTransmission && typeof hud.gear === 'number' ? 'D' : hud.gear}
            </span>
          </div>

          {hud.automaticTransmission ? (
            <AutomaticGearSelector
              selected={hud.gear === 'R' || hud.gear === 'N' ? hud.gear : 'D'}
              onSelect={onSetAutomaticSelector}
              className="desktop-h-pattern"
            />
          ) : (
            <ManualGearShifter gear={hud.gear} onSetGear={onSetGear} className="desktop-h-pattern" />
          )}
        </div>
      </div>
    </div>
  );
}

function AutomaticGearSelector({
  selected,
  onSelect,
  className,
}: {
  selected: AutomaticGearSelector;
  onSelect: (selector: AutomaticGearSelector) => void;
  className: string;
}) {
  return (
    <div className={`automatic-gear-selector ${className}`} role="group" aria-label="Automatic transmission selector">
      <div className="gear-shifter-heading">
        <span>AUTO</span>
        <span>{selected}</span>
      </div>
      <div className="automatic-gear-options">
        {(['D', 'R', 'N'] as const).map((selector) => (
          <button
            type="button"
            key={selector}
            aria-pressed={selected === selector}
            onClick={() => onSelect(selector)}
            className={`automatic-gear-option ${selected === selector ? 'is-selected' : ''}`}
          >
            {selector}
          </button>
        ))}
      </div>
    </div>
  );
}

const GEAR_SLOT_POSITIONS: Record<Exclude<GearValue, 'R'>, { x: string; y: string }> = {
  1: { x: '16.66%', y: '16%' },
  2: { x: '16.66%', y: '84%' },
  3: { x: '50%', y: '16%' },
  4: { x: '50%', y: '84%' },
  5: { x: '83.33%', y: '16%' },
  6: { x: '83.33%', y: '84%' },
  N: { x: '50%', y: '50%' },
};

function ManualGearShifter({
  gear,
  onSetGear,
  className,
}: {
  gear: GearValue;
  onSetGear: (gear: GearValue) => boolean;
  className: string;
}) {
  const [dragGear, setDragGear] = useState<GearValue | null>(null);
  const [shiftHint, setShiftHint] = useState('');
  const activePointer = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!shiftHint) return;
    const timer = window.setTimeout(() => setShiftHint(''), 1800);
    return () => window.clearTimeout(timer);
  }, [shiftHint]);

  const findGearAt = (panel: HTMLDivElement, x: number, y: number): GearValue | null => {
    const reverse = panel.querySelector<HTMLElement>('[data-gear-reverse]');
    if (reverse) {
      const rect = reverse.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return 'R';
    }

    const track = panel.querySelector<HTMLElement>('[data-gear-track]');
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;

    const column = Math.min(2, Math.floor(((x - rect.left) / rect.width) * 3));
    const rowPosition = (y - rect.top) / rect.height;
    if (column === 1 && Math.abs(rowPosition - 0.5) < 0.13) return 'N';

    const rows: Array<Array<Exclude<GearValue, 'R' | 'N'>>> = [
      [1, 3, 5],
      [2, 4, 6],
    ];
    return rows[rowPosition < 0.5 ? 0 : 1][column];
  };

  const updateDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointer.current !== event.pointerId || !panelRef.current) return;
    setDragGear(findGearAt(panelRef.current, event.clientX, event.clientY));
  };

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.closest('[data-gear-shifter-zone]')) return;
    event.preventDefault();
    activePointer.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateDrag(event);
    setShiftHint('');
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointer.current !== event.pointerId) return;
    const nextGear = panelRef.current
      ? findGearAt(panelRef.current, event.clientX, event.clientY)
      : null;
    activePointer.current = null;
    setDragGear(null);
    if (nextGear !== null && !onSetGear(nextGear)) {
      setShiftHint('Press and hold the clutch to shift');
    }
  };

  const cancelDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    setDragGear(null);
  };

  const displayedGear = dragGear ?? gear;
  const slot = displayedGear === 'R' ? null : GEAR_SLOT_POSITIONS[displayedGear];

  return (
    <div
      ref={panelRef}
      className={`gear-shifter-panel ${className}`}
      role="group"
      aria-label="Manual H-pattern gear shifter. Drag the lever to a gear while holding the clutch."
      onPointerDown={startDrag}
      onPointerMove={updateDrag}
      onPointerUp={finishDrag}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
    >
      <div className="gear-shifter-heading">
        <span>H-PATTERN</span>
        <span data-testid="hud-gear">{gear}</span>
      </div>
      <div className="gear-shifter-track" data-gear-track data-gear-shifter-zone>
        <span className="gear-shifter-line gear-shifter-horizontal" />
        <span className="gear-shifter-line gear-shifter-vertical gear-shifter-left" />
        <span className="gear-shifter-line gear-shifter-vertical gear-shifter-center" />
        <span className="gear-shifter-line gear-shifter-vertical gear-shifter-right" />
        {([
          { value: 1, position: 'mobile-gear-top-left' },
          { value: 2, position: 'mobile-gear-bottom-left' },
          { value: 3, position: 'mobile-gear-top-center' },
          { value: 4, position: 'mobile-gear-bottom-center' },
          { value: 5, position: 'mobile-gear-top-right' },
          { value: 6, position: 'mobile-gear-bottom-right' },
        ] as const).map(({ value, position }) => (
          <span
            key={value}
            className={`gear-shifter-label ${position} ${gear === value ? 'is-selected' : ''}`}
          >
            {value}
          </span>
        ))}
        <span className={`gear-shifter-neutral-label ${gear === 'N' ? 'is-selected' : ''}`}>N</span>
        {slot && (
          <span
            className="gear-shifter-lever"
            style={{ left: slot.x, top: slot.y }}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="gear-shifter-reverse-zone" data-gear-reverse data-gear-shifter-zone>
        <span className="gear-shifter-reverse-label">R</span>
        {displayedGear === 'R' && <span className="gear-shifter-lever" aria-hidden="true" />}
      </div>
      {shiftHint && <div className="gear-shifter-hint" role="status">{shiftHint}</div>}
    </div>
  );
}
