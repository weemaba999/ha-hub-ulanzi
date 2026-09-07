// Smart Dialer — encoder that adjusts whatever entity is in edit mode.
// When no edit mode active, shows "EDIT —" placeholder.
// When activated by long-press elsewhere, takes over and shows live value.
//
// Cover preset snapping (0.12.0)
// ------------------------------
// Covers are slow. Stepping a roller shutter in 10% increments means a dozen
// service calls and a motor that never settles. So a Smart Dialer bound to a
// cover can be given a preset list ("0,66:Half,75:Zonwering,100"): each rotation
// click then jumps to the next preset in the turn direction instead of
// position ± step. Presets apply to covers only — lights, climate, media and
// fans keep the step behaviour, since those react instantly and benefit from
// fine control.

// Rotation clicks arrive far faster than a shutter can move, so cover service
// calls are rate-limited: first click fires immediately, then at most one call
// per MIN_CALL_INTERVAL_MS with the last requested value winning.
const MIN_CALL_INTERVAL_MS = 500;

// A cover position counts as "on" a preset within this many percent. Used for
// naming the active preset on the display and for deciding where a rotation
// departs from.
const PRESET_TOLERANCE = 5;

// How long a chosen target stays authoritative for snapping purposes. The
// editMode optimistic value only holds for 1.5s, which is nothing for a shutter
// that takes 20s to travel — without this, a second click a few seconds later
// would depart from the stale live position and snap backwards.
const PENDING_TTL_MS = 45000;

class SmartDialerAction {
  constructor(ctx) {
    this.context = ctx;
    this._activatedHandler = null;
    this._deactivatedHandler = null;
    this._cacheHandler = null;

    // Rate limiter state (cover service calls only).
    this._lastCallAt = 0;
    this._pendingCallFn = null;
    this._pendingCallTimer = null;

    // Snapping reference: the position the user last asked for, held until the
    // cover actually gets there (or the TTL expires).
    this._pendingTarget = null;
    this._pendingUntil = 0;
    this._pendingEntityId = null;
    this._pendingSawMovement = false;
  }

  static type() { return 'com.ulanzi.ulanzistudio.hahub.smartdialer'; }

  attach(deps) {
    this.deps = deps;

    this._activatedHandler = () => this.render();
    this._deactivatedHandler = () => { this.clearPending(); this.render(); };
    this._valueChangedHandler = () => this.render();
    this._cacheHandler = (e) => {
      const active = this.deps.editMode.active;
      if (active && e.detail.entityId === active.entityId) {
        this.reconcilePending();
        this.render();
      }
    };

    deps.editMode.addEventListener('edit-activated', this._activatedHandler);
    deps.editMode.addEventListener('edit-deactivated', this._deactivatedHandler);
    deps.editMode.addEventListener('edit-value-changed', this._valueChangedHandler);
    deps.cache.addEventListener('entity-changed', this._cacheHandler);
    deps.cache.addEventListener('refreshed', () => this.render());
  }

  detach() {
    if (this._activatedHandler) {
      this.deps.editMode.removeEventListener('edit-activated', this._activatedHandler);
      this.deps.editMode.removeEventListener('edit-deactivated', this._deactivatedHandler);
      this.deps.editMode.removeEventListener('edit-value-changed', this._valueChangedHandler);
      this.deps.cache.removeEventListener('entity-changed', this._cacheHandler);
    }
    if (this._pendingCallTimer) {
      clearTimeout(this._pendingCallTimer);
      this._pendingCallTimer = null;
    }
  }

  configure(param) {
    this.deps.settings.setKey(this.context, {
      step: parseInt(param?.step) || 10,
      idleLabel: (param?.idleLabel || 'EDIT').trim(),
      theme: param?.theme || 'cool',
      presets: SmartDialerAction.parsePresets(param?.presets)
    });
    this.render();
  }

  // ─── Presets ──────────────────────────────────────────────────────
  // Config is a comma-separated list. Each item is a percentage, optionally
  // followed by ":name" — "0:Dicht,66:Half,75:Zonwering,100:Open". Invalid items are
  // dropped rather than failing the whole list, so a typo costs one preset
  // instead of the feature. Result is sorted ascending and de-duplicated.
  static parsePresets(raw) {
    if (!raw || typeof raw !== 'string') return [];
    const out = [];
    const seen = new Set();

    for (const chunk of raw.split(',')) {
      const item = chunk.trim();
      if (!item) continue;

      const sep = item.indexOf(':');
      const valuePart = (sep === -1 ? item : item.slice(0, sep)).trim();
      const namePart = sep === -1 ? '' : item.slice(sep + 1).trim();

      const value = parseInt(valuePart, 10);
      if (isNaN(value) || value < 0 || value > 100) continue;
      if (seen.has(value)) continue;

      seen.add(value);
      out.push({ value, name: namePart || null });
    }

    out.sort((a, b) => a.value - b.value);
    return out;
  }

  // Presets only drive covers; every other edit type keeps step behaviour.
  presetsFor(active) {
    if (!active || active.type !== 'position') return [];
    const cfg = this.deps.settings.getKey(this.context);
    return Array.isArray(cfg.presets) ? cfg.presets : [];
  }

  // The preset a position sits on, within PRESET_TOLERANCE. Null when between.
  presetAt(presets, position) {
    if (position == null) return null;
    let best = null;
    let bestDist = Infinity;
    for (const p of presets) {
      const dist = Math.abs(p.value - position);
      if (dist <= PRESET_TOLERANCE && dist < bestDist) {
        best = p;
        bestDist = dist;
      }
    }
    return best;
  }

  presetLabel(preset) {
    if (!preset) return '';
    return preset.name || (preset.value + '%');
  }

  // Next preset in the turn direction. Departs from the preset the position is
  // already on (so a click always moves) or, when the position sits between two
  // presets, from the position itself — which lands on the neighbour in that
  // direction. Clamps at the outermost preset: no wrap-around, because a
  // shutter slamming from closed to fully open on one extra click is a
  // surprise nobody wants.
  nextPreset(presets, position, direction) {
    if (!presets.length) return null;
    if (position == null) return direction > 0 ? presets[presets.length - 1] : presets[0];

    const on = this.presetAt(presets, position);
    if (on) {
      const idx = presets.indexOf(on);
      const nextIdx = idx + (direction > 0 ? 1 : -1);
      if (nextIdx < 0 || nextIdx >= presets.length) return on;  // clamped
      return presets[nextIdx];
    }

    if (direction > 0) {
      return presets.find(p => p.value > position) || presets[presets.length - 1];
    }
    for (let i = presets.length - 1; i >= 0; i--) {
      if (presets[i].value < position) return presets[i];
    }
    return presets[0];
  }

  // ─── Pending target ───────────────────────────────────────────────
  setPending(entityId, target) {
    this._pendingEntityId = entityId;
    this._pendingTarget = target;
    this._pendingUntil = Date.now() + PENDING_TTL_MS;
    this._pendingSawMovement = false;
  }

  clearPending() {
    this._pendingTarget = null;
    this._pendingUntil = 0;
    this._pendingEntityId = null;
    this._pendingSawMovement = false;
  }

  pendingTarget() {
    if (this._pendingTarget == null) return null;
    const active = this.deps.editMode.active;
    if (!active || active.entityId !== this._pendingEntityId) return null;
    if (Date.now() > this._pendingUntil) {
      this.clearPending();
      return null;
    }
    return this._pendingTarget;
  }

  // Drop the pending target once the cover has stopped travelling: either it
  // arrived, or it was stopped short (obstruction, dial press, wall switch) and
  // the live position is the honest departure point again.
  //
  // The movement flag matters. Between sending set_cover_position and the motor
  // actually starting, HA still reports 'open'/'closed' at the old position —
  // clearing on that would throw away the target a click later and snap the
  // next rotation straight back where it came from. So a stop only counts once
  // the cover has been seen moving.
  reconcilePending() {
    const target = this.pendingTarget();
    if (target == null) return;
    const ent = this.deps.cache.get(this._pendingEntityId);
    if (!ent) return;

    if (ent.state === 'opening' || ent.state === 'closing') {
      this._pendingSawMovement = true;
      return;
    }

    const pos = ent.attributes?.current_position;
    if (pos == null) { this.clearPending(); return; }
    if (Math.abs(pos - target) <= PRESET_TOLERANCE) { this.clearPending(); return; }
    if (this._pendingSawMovement) this.clearPending();
  }

  // ─── Rate limiting ────────────────────────────────────────────────
  // Trailing rate limiter: fires the first call straight away, then holds any
  // further calls until MIN_CALL_INTERVAL_MS has passed, keeping only the most
  // recent one. Spinning the dial fast therefore produces one call now and one
  // call per half-second, ending on whatever preset the dial stopped at.
  rateLimited(fn) {
    this._pendingCallFn = fn;
    if (this._pendingCallTimer) return;

    const wait = this._lastCallAt + MIN_CALL_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      this.flushCall();
      return;
    }
    this._pendingCallTimer = setTimeout(() => this.flushCall(), wait);
  }

  flushCall() {
    this._pendingCallTimer = null;
    const fn = this._pendingCallFn;
    this._pendingCallFn = null;
    if (!fn) return;
    this._lastCallAt = Date.now();
    fn();
  }

  // Read the current numeric value of the entity in edit mode.
  // Returns null only if entity doesn't exist; returns 0 for off-state lights/media.
  currentValue() {
    const active = this.deps.editMode.active;
    if (!active) return null;

    // Optimistic value takes priority — set when user just rotated and
    // we're waiting for HA to confirm. Prevents flicker.
    // Exception: covers driven by presets. There the display is meant to show
    // the shutter's live travel, with the chosen target shown in the label
    // instead, so the optimistic value is skipped.
    const usePresets = this.presetsFor(active).length > 0;
    if (!usePresets) {
      const optimistic = this.deps.editMode.getOptimistic();
      if (optimistic != null) return optimistic;
    }

    const ent = this.deps.cache.get(active.entityId);
    if (!ent) return null;

    const isOff = ent.state === 'off' || ent.state === 'unavailable' ||
                  ent.state === 'idle' || ent.state === 'paused' ||
                  ent.state === 'standby';

    switch (active.type) {
      case 'brightness': {
        if (isOff) return 0;
        const b = ent.attributes?.brightness;
        return b != null ? Math.round((b / 255) * 100) : 0;
      }
      case 'volume': {
        const v = ent.attributes?.volume_level;
        return v != null ? Math.round(v * 100) : 0;
      }
      case 'temperature':
        // Climate target temperature — use current setpoint or current temp
        return ent.attributes?.temperature ??
               ent.attributes?.current_temperature ?? 20;
      case 'position':
        return ent.attributes?.current_position ?? 0;
      case 'percentage':
        return ent.attributes?.percentage ?? 0;
      default:
        return null;
    }
  }

  // Where a rotation departs from. Normally the live value, but while a preset
  // target is outstanding it's that target — the shutter is still travelling
  // there and the next click should continue from the destination.
  snapBase() {
    const pending = this.pendingTarget();
    if (pending != null) return pending;
    return this.currentValue();
  }

  isEntityOn() {
    const active = this.deps.editMode.active;
    if (!active) return false;
    const ent = this.deps.cache.get(active.entityId);
    if (!ent) return false;
    const offStates = ['off', 'unavailable', 'unknown', 'idle', 'paused', 'standby'];
    return !offStates.includes(ent.state);
  }

  render() {
    const cfg = this.deps.settings.getKey(this.context);
    const active = this.deps.editMode.active;

    if (!active) {
      // Idle state — show placeholder
      const data = window.IconRenderer.renderSensor({
        value: '—', unit: '', label: cfg.idleLabel,
        muted: true, theme: cfg.theme
      });
      $UD.setBaseDataIcon(this.context, data, '');
      return;
    }

    // Edit mode active — show entity name + current value
    const ent = this.deps.cache.get(active.entityId);
    const v = this.currentValue();
    const entityLabel = (ent?.attributes?.friendly_name || active.entityId.split('.').pop() || '').slice(0, 12).toUpperCase();
    const unit = this.unitFor(active.type);

    const data = window.IconRenderer.renderSensor({
      value: v != null ? Math.round(v) : '—',
      unit,
      label: this.displayLabel(active, v, entityLabel),
      theme: cfg.theme
    });
    $UD.setBaseDataIcon(this.context, data, '');
  }

  // Label under the value. With presets configured, it names where the cover
  // is ("Zonwering") or where it's heading ("> Zonwering") — far more useful
  // than repeating the entity name the user just long-pressed.
  displayLabel(active, value, fallback) {
    const presets = this.presetsFor(active);
    if (!presets.length) return fallback;

    const target = this.pendingTarget();
    if (target != null && (value == null || Math.abs(value - target) > PRESET_TOLERANCE)) {
      const heading = presets.find(p => p.value === target);
      return ('> ' + (this.presetLabel(heading) || target + '%')).slice(0, 14);
    }

    // Only named presets earn the label; an unnamed one would just repeat the
    // percentage that's already displayed above it.
    const on = this.presetAt(presets, value);
    if (on && on.name) return on.name.slice(0, 14).toUpperCase();

    return fallback;
  }

  unitFor(type) {
    switch (type) {
      case 'brightness': case 'volume': case 'position': case 'percentage': return '%';
      case 'temperature': return '°';
      default: return '';
    }
  }

  async adjust(direction) {
    const active = this.deps.editMode.active;
    if (!active) return;
    const cfg = this.deps.settings.getKey(this.context);
    const presets = this.presetsFor(active);

    // Refresh edit mode timeout — user is actively interacting
    this.deps.editMode.refresh();

    // ── Cover with presets: snap to the neighbouring preset ──
    if (presets.length) {
      const base = this.snapBase();
      const next = this.nextPreset(presets, base, direction);
      if (!next) return;

      const target = next.value;
      this.setPending(active.entityId, target);
      // Still publish the optimistic value: the source key (HA Toggle) renders
      // from it, and it should show the destination the moment it's picked.
      this.deps.editMode.setOptimistic(target);
      this.deps.editMode.dispatchEvent(new CustomEvent('edit-value-changed'));
      this.render();

      const entityId = active.entityId;
      this.rateLimited(async () => {
        const ok = await this.deps.client.callService('cover', 'set_cover_position',
          { position: target }, { entity_id: entityId });
        if (!ok) {
          console.warn('[HA Hub] Smart Dialer: preset call failed for', entityId, target);
          this.clearPending();
          this.render();
        }
      });
      return;
    }

    const cur = this.currentValue();
    if (cur == null) {
      console.warn('[HA Hub] Smart Dialer: no current value for', active.entityId);
      return;
    }

    let target = cur + direction * cfg.step;
    // Clamp by edit type
    const limits = {
      brightness: [0, 100], volume: [0, 100],
      position: [0, 100], percentage: [0, 100],
      temperature: [10, 35]
    };
    const [lo, hi] = limits[active.type] || [0, 100];
    target = Math.max(lo, Math.min(hi, target));

    // Optimistic update: tell EditModeManager the new value immediately so
    // source-key and dialer can render it without waiting for HA's
    // state-changed echo (which may take 200-500ms).
    this.deps.editMode.setOptimistic(target);
    // Trigger an immediate re-render across all subscribers
    this.deps.editMode.dispatchEvent(new CustomEvent('edit-value-changed'));

    const entityId = active.entityId;
    let ok = false;

    switch (active.type) {
      case 'brightness':
        // light.turn_on with brightness_pct auto-powers-on
        if (target === 0) {
          ok = await this.deps.client.callService('light', 'turn_off', null, { entity_id: entityId });
        } else {
          ok = await this.deps.client.callService('light', 'turn_on',
            { brightness_pct: target }, { entity_id: entityId });
        }
        break;

      case 'volume':
        ok = await this.deps.client.callService('media_player', 'volume_set',
          { volume_level: target / 100 }, { entity_id: entityId });
        break;

      case 'temperature': {
        // Climate: if entity is off, first set HVAC mode to enable temperature control.
        if (!this.isEntityOn()) {
          const ent = this.deps.cache.get(entityId);
          // Pick the first available non-off mode
          const modes = ent?.attributes?.hvac_modes || [];
          const preferredMode = modes.find(m => m !== 'off') || 'auto';
          await this.deps.client.callService('climate', 'set_hvac_mode',
            { hvac_mode: preferredMode }, { entity_id: entityId });
          // Brief delay so HA updates state before set_temperature
          await new Promise(r => setTimeout(r, 200));
        }
        ok = await this.deps.client.callService('climate', 'set_temperature',
          { temperature: target }, { entity_id: entityId });
        break;
      }

      case 'position':
        // No presets configured — rate-limit anyway, the motor is the
        // bottleneck whichever way the target was picked.
        this.rateLimited(async () => {
          const done = await this.deps.client.callService('cover', 'set_cover_position',
            { position: target }, { entity_id: entityId });
          if (!done) console.warn('[HA Hub] Smart Dialer: service call failed for', entityId, 'position');
        });
        return;

      case 'percentage':
        // Fan: if off, turn_on with percentage
        if (!this.isEntityOn() && target > 0) {
          ok = await this.deps.client.callService('fan', 'turn_on',
            { percentage: target }, { entity_id: entityId });
        } else if (target === 0) {
          ok = await this.deps.client.callService('fan', 'turn_off', null, { entity_id: entityId });
        } else {
          ok = await this.deps.client.callService('fan', 'set_percentage',
            { percentage: target }, { entity_id: entityId });
        }
        break;
    }

    if (!ok) {
      console.warn('[HA Hub] Smart Dialer: service call failed for', entityId, active.type);
    }
  }

  async onDialDown() {
    const active = this.deps.editMode.active;
    if (!active) return;
    this.deps.editMode.refresh();
    // Press = toggle in edit context
    const domain = active.entityId.split('.')[0];
    if (['light', 'media_player', 'fan', 'switch'].includes(domain)) {
      await this.deps.client.callService(domain, 'toggle', null, { entity_id: active.entityId });
      return;
    }
    if (domain !== 'cover') return;

    // Cover: a press while the motor runs is a panic stop — that's what a hand
    // reaches for. Standing still, it's an open/close toggle.
    const ent = this.deps.cache.get(active.entityId);
    const moving = ent?.state === 'opening' || ent?.state === 'closing';

    if (moving) {
      this.clearPending();
      this.deps.editMode.clearOptimistic();
      await this.deps.client.callService('cover', 'stop_cover', null, { entity_id: active.entityId });
      this.render();
      return;
    }

    // cover.toggle opens a closed cover and closes anything else; mirror that
    // in the pending target so the display shows where it's heading.
    const closed = ent?.state === 'closed' || ent?.attributes?.current_position === 0;
    this.setPending(active.entityId, closed ? 100 : 0);
    await this.deps.client.callService('cover', 'toggle', null, { entity_id: active.entityId });
    this.render();
  }

  onDialRotateLeft()  { this.adjust(-1); }
  onDialRotateRight() { this.adjust(+1); }
}

window.SmartDialerAction = SmartDialerAction;
