# Changelog

All notable changes to HA Hub for UlanziDeck.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.12.0] - 2026-09-07

### Added
- **HA Smart Dialer: cover preset snapping.** New optional per-dialer
  "Cover presets" field taking a comma-separated list, e.g.
  `0,66:Half,75:Zonwering,100`. With it filled in, each rotation click jumps to the
  next preset in the turn direction instead of stepping by a fixed amount.
  Clamps at the outermost preset — no wrap-around, so an extra click at the
  bottom never sends a shutter all the way back up. When the position sits
  between two presets, the click lands on the neighbour in that direction.
  Leave the field empty and the dialer keeps its existing position ± step
  behaviour. Presets apply to covers only; lights, climate, media players and
  fans are unaffected.
- Optional `:name` per preset. A named preset that the cover is sitting on
  (within 5%) is shown under the live position — `75:Zonwering` renders as
  ZONWERING. While travelling, the label shows the destination instead
  (`> Zonwering`), since the position readout is busy showing where the cover
  actually is.

### Changed
- **Smart Dialer dial press on covers** now stops a moving cover
  (state `opening`/`closing`) and toggles open/closed otherwise. Previously it
  always sent `stop_cover`, which did nothing on a stationary cover.
- **Cover service calls are rate-limited** to roughly two per second, last
  value wins, with the first click firing immediately. Spinning the dial used
  to fire one `set_cover_position` per click at a motor that could not keep up.
  Applies to covers with and without presets.
- Smart Dialer tracks the position it last asked a cover for until the cover
  arrives, stops short, or 45 seconds pass. Without this, a second click a few
  seconds later departed from the stale live position — the shutter is slower
  than the 1.5s optimistic window — and snapped backwards.

## [0.11.13] - 2026-05-04

### Fixed
- Property Inspector form now correctly repopulates with stored config when
  a tile is re-clicked. Previously, the SDK's `onAdd` event with empty
  param caused the form to look empty, even though the action was still
  working correctly. Now the PI explicitly queries the main service for
  current settings via `get-key-settings` round-trip.

## [0.11.12] - 2026-05-04

### Fixed
- Pulse with custom color no longer flickers between state color and pulse
  color. When `pulseColor` is configured, the pulse now varies intensity
  of that single color (dim → bright) instead of mixing with the state
  color.
- Added smart-merge in main service config flow: incoming settings with
  empty critical fields no longer wipe previously-stored values. Phantom
  change events from programmatic form fills can no longer corrupt
  config.

### Added
- HA Smart Toggle: optional "Show ⚡ FORCED badge when action entity is on"
  checkbox. Default off. Useful for force-override patterns
  (`input_boolean.deferrable_*_forced`), hidden by default for other use
  cases.

## [0.11.11] - 2026-05-04

### Fixed
- Cache busters added to all PI HTML script and stylesheet imports
  (`_shared.js?v=X.Y.Z`). Ulanzi Studio's webview caches aggressively;
  without this, plugin updates required manual cache wipes.

## [0.11.9] - 2026-05-04

### Added
- **Pulse color** configurable in HA Toggle, HA Smart Toggle, and HA
  Aggregate. Visual color picker + hex text input + 5 quick-pick presets
  (red, amber, green, cyan, purple).

### Fixed
- Mode selection (Per-tile flip / Puzzle reveal) now uses JS-managed text
  indicators (●/○) for reliability across Electron versions.

## [0.11.7] - 2026-05-04

### Added
- Reveal mode is now a clean radio-button choice between **Per-tile flip**
  and **🧪 Puzzle reveal** (experimental).

### Fixed
- Tile config no longer wipes when toggling reveal options. Safety guard
  in `sendConfig` refuses to send a partial config if previously-set
  critical fields would become empty.

## [0.11.4] - 2026-05-03

### Added
- **Coordinated puzzle reveal** (experimental, opt-in): all HA Hub keys
  collectively render ONE giant HA-style logo at page-switch, then each
  tile flips to its own content. Auto-detects deck dimensions from
  observed `key: "row_col"` strings.

## [0.11.3] - 2026-05-03

### Added
- **HA logo reveal animation** on page switch. Each key briefly shows the
  HA-style logo on a brand-blue background, then crossfades to its normal
  content. Per-key independent timing.

## [0.11.0] - 2026-05-03

### Added
- **HA Smart Dialer** — universal encoder action. Long-press any HA Toggle
  / Smart Toggle bound to a light/climate/cover/media_player/fan to
  activate Edit Mode; rotate Smart Dialer to adjust brightness /
  temperature / volume / position / percentage. Auto-power-on when off.
  Auto-exits after 15s idle.
- **Long-press edit mode** on Toggle and Smart Toggle. Source key pulses
  cyan and shows live value while dialing.
- **Custom on/off text** on HA Toggle.

### Changed
- Long-press timing 700ms (was 500ms).
- All UI text translated to English.

## [0.10.0] - 2026-05-03

### Added
- HA Smart Toggle — separate display + action entity.
- HA Aggregate — count multi-entity active states with pulse.
- Pulse animation on HA Toggle.

## [0.9.0 → 0.9.8] - 2026-05-03

Initial public beta. Five action types (Toggle, Scene, Service Call,
Sensor, Encoder), live state via WebSocket, entity picker with
friendly-name search, six themes, global connection settings, "Test
connection" button. Worked through ~6 SDK quirks during initial
development.
