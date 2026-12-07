import type {
  AquariumSettings,
  CameraModeId,
  LightingPresetId,
  QualityProfileId,
} from '../types';

const STORAGE_KEY = 'reef_aquarium_3d_settings_v1';

export interface HUDCallbacks {
  onPresetSelect: (preset: LightingPresetId) => void;
  onTimeOfDayChange: (hour: number) => void;
  onSpectrumManualChange: () => void;
  onCameraAction: (action: string) => void;
  onQualityChange: (quality: QualityProfileId) => void;
  onWakeLockToggle: (enabled: boolean) => void;
}

export class ReefHUD {
  private readonly topHud = document.getElementById('top-hud')!;
  private readonly drawer = document.getElementById('control-drawer')!;
  private readonly btnToggleDrawer = document.getElementById('btn-toggle-drawer')!;
  private readonly btnCloseDrawer = document.getElementById('btn-close-drawer')!;
  private readonly btnHideUi = document.getElementById('btn-hide-ui')!;
  private readonly btnMacroExit = document.getElementById('btn-macro-exit')!;
  private readonly gestureToast = document.getElementById('gesture-toast')!;

  private readonly readoutSpectrum = document.getElementById('readout-spectrum')!;
  private readonly readoutCamera = document.getElementById('readout-camera')!;
  private readonly spectrumDot = document.getElementById('spectrum-dot')!;

  private readonly sliderTime = document.getElementById('slider-time') as HTMLInputElement;
  private readonly valTime = document.getElementById('val-time')!;
  private readonly sliderActinic = document.getElementById('slider-actinic') as HTMLInputElement;
  private readonly valActinic = document.getElementById('val-actinic')!;
  private readonly sliderWhite = document.getElementById('slider-white') as HTMLInputElement;
  private readonly valWhite = document.getElementById('val-white')!;
  private readonly chkSyncClock = document.getElementById('chk-sync-clock') as HTMLInputElement;

  private readonly sliderCaustics = document.getElementById('slider-caustics') as HTMLInputElement;
  private readonly valCaustics = document.getElementById('val-caustics')!;
  private readonly sliderFlow = document.getElementById('slider-flow') as HTMLInputElement;
  private readonly valFlow = document.getElementById('val-flow')!;
  private readonly sliderTurbidity = document.getElementById('slider-turbidity') as HTMLInputElement;
  private readonly valTurbidity = document.getElementById('val-turbidity')!;

  private readonly sliderDof = document.getElementById('slider-dof') as HTMLInputElement;
  private readonly valDof = document.getElementById('val-dof')!;
  private readonly selectQuality = document.getElementById('select-quality') as HTMLSelectElement;
  private readonly chkWakeLock = document.getElementById('chk-wakelock') as HTMLInputElement;
  private readonly wakeLockLabel = document.getElementById('wakelock-label')!;

  private drawerOpen = false;
  private cleanMode = false;
  private idleTimer: number | null = null;

  private readonly settings: AquariumSettings;
  private readonly callbacks: HUDCallbacks;

  constructor(
    settings: AquariumSettings,
    callbacks: HUDCallbacks
  ) {
    this.settings = settings;
    this.callbacks = callbacks;
    this.loadSavedSettings();
    this.syncDomFromSettings();
    this.bindEvents();
    this.resetIdleTimer();

    window.setTimeout(() => {
      this.gestureToast.classList.add('fade-out');
    }, 6500);
  }

  private loadSavedSettings(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<AquariumSettings>;
      Object.assign(this.settings, parsed);
    } catch {
      // Ignore private browsing storage restrictions on iOS Safari
    }
  }

  private persistSettings(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage quota / private mode
    }
  }

  private formatHour(h: number): string {
    const wrapped = ((h % 24) + 24) % 24;
    const hrs = Math.floor(wrapped);
    const mins = Math.floor((wrapped - hrs) * 60);
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
  }

  public syncDomFromSettings(): void {
    this.sliderTime.value = String(this.settings.timeOfDay);
    this.valTime.textContent = this.formatHour(this.settings.timeOfDay);

    this.sliderActinic.value = String(this.settings.actinicChannel);
    this.valActinic.textContent = `${Math.round(this.settings.actinicChannel * 100)}%`;

    this.sliderWhite.value = String(this.settings.whiteChannel);
    this.valWhite.textContent = `${Math.round(this.settings.whiteChannel * 100)}%`;

    this.chkSyncClock.checked = this.settings.syncSystemClock;

    this.sliderCaustics.value = String(this.settings.causticsStrength);
    this.valCaustics.textContent = `${Math.round(this.settings.causticsStrength * 100)}%`;

    this.sliderFlow.value = String(this.settings.flowStrength);
    this.valFlow.textContent = `${Math.round(this.settings.flowStrength * 100)}%`;

    this.sliderTurbidity.value = String(this.settings.turbidity);
    this.valTurbidity.textContent = `${Math.round(this.settings.turbidity * 100)}%`;

    this.sliderDof.value = String(this.settings.macroDof);
    this.valDof.textContent = `${Math.round(this.settings.macroDof * 100)}%`;

    this.selectQuality.value = this.settings.quality;
    this.chkWakeLock.checked = this.settings.wakeLockEnabled;

    document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === this.settings.preset);
    });
  }

  public updateReadout(kelvinLabel: string, dotColorHex: string, cameraLabel: string, mode: CameraModeId): void {
    this.readoutSpectrum.textContent = kelvinLabel;
    this.spectrumDot.style.backgroundColor = dotColorHex;
    this.readoutCamera.textContent = cameraLabel;
    this.btnMacroExit.classList.toggle('hidden', mode !== 'macro');

    if (this.settings.syncSystemClock) {
      this.sliderTime.value = String(this.settings.timeOfDay);
      this.valTime.textContent = this.formatHour(this.settings.timeOfDay);
      this.sliderActinic.value = String(this.settings.actinicChannel);
      this.valActinic.textContent = `${Math.round(this.settings.actinicChannel * 100)}%`;
      this.sliderWhite.value = String(this.settings.whiteChannel);
      this.valWhite.textContent = `${Math.round(this.settings.whiteChannel * 100)}%`;
    }
  }

  public syncCameraButtons(activeAction: string): void {
    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === activeAction);
    });
  }

  public setWakeLockStatus(active: boolean, supported: boolean): void {
    if (!supported) {
      this.wakeLockLabel.textContent = 'Blokada wygaszania (automatyczna w iOS 16.4+)';
      return;
    }
    this.wakeLockLabel.textContent = active
      ? 'Nie wygaszaj ekranu (aktywne)'
      : 'Nie wygaszaj ekranu (StandBy)';
  }

  public notifyUserActivity(): void {
    if (this.cleanMode) {
      this.cleanMode = false;
      this.topHud.classList.remove('clean-hidden');
    }
    this.topHud.classList.remove('idle-hidden');
    this.resetIdleTimer();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
    }
    this.idleTimer = window.setTimeout(() => {
      if (!this.drawerOpen) {
        this.topHud.classList.add('idle-hidden');
      }
    }, 5500);
  }

  private setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
    this.drawer.classList.toggle('open', open);
    this.drawer.setAttribute('aria-hidden', String(!open));
    this.btnToggleDrawer.setAttribute('aria-expanded', String(open));
    this.notifyUserActivity();
  }

  private bindEvents(): void {
    this.btnToggleDrawer.addEventListener('click', () => {
      this.setDrawerOpen(!this.drawerOpen);
    });

    this.btnCloseDrawer.addEventListener('click', () => {
      this.setDrawerOpen(false);
    });

    this.btnHideUi.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setDrawerOpen(false);
      this.cleanMode = true;
      this.topHud.classList.add('clean-hidden');
      this.gestureToast.classList.add('fade-out');
    });

    this.btnMacroExit.addEventListener('click', () => {
      this.callbacks.onCameraAction('orbit');
      this.syncCameraButtons('orbit');
    });

    // Tab switching
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((tab) => {
      tab.addEventListener('click', () => {
        const targetTab = tab.dataset.tab;
        document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
          const isMatch = b === tab;
          b.classList.toggle('active', isMatch);
          b.setAttribute('aria-selected', String(isMatch));
        });
        document.querySelectorAll<HTMLElement>('.tab-panel').forEach((panel) => {
          panel.classList.toggle('active', panel.id === `panel-${targetTab}`);
        });
      });
    });

    // Lighting presets
    document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset as LightingPresetId;
        this.settings.syncSystemClock = false;
        this.callbacks.onPresetSelect(preset);
        this.syncDomFromSettings();
        this.persistSettings();
      });
    });

    this.sliderTime.addEventListener('input', () => {
      this.settings.syncSystemClock = false;
      this.settings.preset = 'custom';
      const hr = parseFloat(this.sliderTime.value);
      this.callbacks.onTimeOfDayChange(hr);
      this.syncDomFromSettings();
      this.persistSettings();
    });

    this.sliderActinic.addEventListener('input', () => {
      this.settings.syncSystemClock = false;
      this.settings.preset = 'custom';
      this.settings.actinicChannel = parseFloat(this.sliderActinic.value);
      this.callbacks.onSpectrumManualChange();
      this.syncDomFromSettings();
      this.persistSettings();
    });

    this.sliderWhite.addEventListener('input', () => {
      this.settings.syncSystemClock = false;
      this.settings.preset = 'custom';
      this.settings.whiteChannel = parseFloat(this.sliderWhite.value);
      this.callbacks.onSpectrumManualChange();
      this.syncDomFromSettings();
      this.persistSettings();
    });

    this.chkSyncClock.addEventListener('change', () => {
      this.settings.syncSystemClock = this.chkSyncClock.checked;
      if (this.settings.syncSystemClock) {
        this.settings.preset = 'custom';
      }
      this.syncDomFromSettings();
      this.persistSettings();
    });

    // Water optics sliders
    this.sliderCaustics.addEventListener('input', () => {
      this.settings.causticsStrength = parseFloat(this.sliderCaustics.value);
      this.valCaustics.textContent = `${Math.round(this.settings.causticsStrength * 100)}%`;
      this.persistSettings();
    });

    this.sliderFlow.addEventListener('input', () => {
      this.settings.flowStrength = parseFloat(this.sliderFlow.value);
      this.valFlow.textContent = `${Math.round(this.settings.flowStrength * 100)}%`;
      this.persistSettings();
    });

    this.sliderTurbidity.addEventListener('input', () => {
      this.settings.turbidity = parseFloat(this.sliderTurbidity.value);
      this.valTurbidity.textContent = `${Math.round(this.settings.turbidity * 100)}%`;
      this.persistSettings();
    });

    // Camera buttons
    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.cam ?? 'orbit';
        this.syncCameraButtons(action);
        this.callbacks.onCameraAction(action);
      });
    });

    this.sliderDof.addEventListener('input', () => {
      this.settings.macroDof = parseFloat(this.sliderDof.value);
      this.valDof.textContent = `${Math.round(this.settings.macroDof * 100)}%`;
      this.persistSettings();
    });

    this.selectQuality.addEventListener('change', () => {
      const q = this.selectQuality.value as QualityProfileId;
      this.settings.quality = q;
      this.callbacks.onQualityChange(q);
      this.persistSettings();
    });

    this.chkWakeLock.addEventListener('change', () => {
      this.settings.wakeLockEnabled = this.chkWakeLock.checked;
      this.callbacks.onWakeLockToggle(this.settings.wakeLockEnabled);
      this.persistSettings();
    });

    window.addEventListener('pointermove', () => {
      if (!this.cleanMode) {
        this.topHud.classList.remove('idle-hidden');
        this.resetIdleTimer();
      }
    });
  }
}
