# DSP_NOTES

These are the planned algorithms for every module and shared system. Each section is updated from **planned** to **implemented** with measured behaviour as milestones land. Reference: the Module-by-Module Technical Reference ("Ref").

Status: **Implemented:** shared blocks (§1), audio safety (§14), Test Signal (§16), **Gen oscillator core (§2, M1B)**, **Gain (§7, M1B)**. Sections §3–§6 and §8–§12 are still **planned**.

---

## 1. Shared building blocks (`src/audio/dsp/`)

| Block | Algorithm | Notes |
|---|---|---|
| PRNG ✅ M1A | xoshiro128** (32-bit state × 4), seeded with splitmix32 (`src/audio/dsp/prng.ts`) | deterministic, fast, no allocation. Per-instance seeds = `hash(patchSeed, moduleId, connectionId, lane)` |
| Gaussian | Box–Muller with a cached second value | used by Agitation distributions |
| Smoothers ✅ M1A | linear ramp; one-pole `y = t + (y−t)·e^(−n/(τ·fs))` (in log2 space for octave-domain parameters); slew limiter (`src/audio/runtime/ModuleParams.ts`) | per-parameter (ARCHITECTURE §4.3) |
| DC blocker ✅ M1A | `y[n] = x[n] − x[n−1] + R·y[n−1]`, R = 1 − 2π·5/fs; state flushed of denormals and non-finite values (`src/audio/dsp/protection.ts`) | output stage; Gen output; Time and Comb feedback loops |
| Saturator | `tanh` via a rational approximation (Padé 7/6), clamped | feedback paths, feedback edges |
| Interpolation | linear; 4-point 3rd-order Hermite; optional 6-point Lagrange for Play's high-quality mode | delay reads, sample playback |
| Biquad / SVF | TPT state-variable filter (Zavalishin) | stable under fast modulation, unlike direct-form biquads. Used in Time feedback filtering and Comb damping |
| FFT | iterative radix-2 complex FFT; real-FFT packing (N/2 complex); precomputed twiddles and bit-reverse tables per size | sizes 64–16384. Allocated in `configure()` |
| Windows | Hann, Hamming, Blackman, Blackman–Harris, sqrt-Hann | precomputed tables |
| Peak/RMS ✅ M1A | per-lane max |x| and mean x² over each telemetry window (≈33 ms), read and cleared per report. Peak hold and decay are done in the UI | meters |

All blocks are allocation-free after construction and are unit-tested in Node.

---

## 2. Gen [Ref §2]: oscillator core ✅ M1B, ratios/detune/randomise ✅ M2A (FM/AM: later)

**Added in M2A**
- **Ratio following:** each component has `ref` (free, or C1…C{n−1}: only lower-numbered components, so there are no cycles) and `ratio` (1/64–64, log). A following component's frequency is computed per sample in component order: f_c = f_ref · ratio · 2^(fine/1200). Its own Frequency control is hidden while it follows.
- **Detune:** 0–100 cents, spread symmetrically across the components (−d … +d), added to each component's fine tuning.
- **Randomisation strategy** (`randomizeGen`): picks a family (harmonic, inharmonic, cluster, spread, sub), sets components after the first to follow C1 at family-appropriate ratios, normalises amplitudes so the linear sum is about 1, honours exclusions and intensity.


**As implemented (M1B)**
- **Components:** 1–16 (config, default 8), one shared routine over flat per-component state.
- **Band-limiting:** saw and square/pulse use PolyBLEP (2-sample); triangle uses PolyBLAMP at both corners, scaled by the slope change × dt (8·dt). Measured alias-to-harmonic power ratios (Blackman–Harris analysis, 16k FFT, 48 kHz):

  | f0 | saw naive → BLEP | square naive → BLEP | triangle naive → BLAMP |
  |---|---|---|---|
  | 997 Hz | −16.0 → −32.4 dB | −17.7 → −33.6 | −49.3 → −52.9 |
  | 2011 Hz | −12.5 → −27.5 | −14.6 → −30.8 | −40.3 → −43.7 |
  | 4567 Hz | −9.1 → −25.9 | −11.4 → −32.1 | −31.4 → −32.8 |
  | 7919 Hz | −6.8 → −26.6 | −9.6 → −39.3 | −26.4 → −25.3 |

  BLEP gives 15–30 dB on saw and square. The 2-point BLAMP gives about 3 dB on triangle, neutral at the top. A 4-point BLAMP (Esqueda et al.) is a recorded refinement.
- **Pulse DC removal:** the pulse output subtracts its exact mean (2·pw − 1), so every width has zero DC (tested 0.1, 0.5, 0.85).
- **Near Nyquist:** periodic waveforms fade linearly between 0.42·fs and 0.49·fs and are silent at or above fs/2. Noise is unaffected.
- **Noise:** white uses a xoshiro128** stream per component (seeded from module seed ⊕ component index), so it's reproducible across reloads. Pink uses Paul Kellet's filter (measured ≈ 9 dB over 3 octaves).
- **Enable gate:** 5 ms linear gate per component. **Waveform switch:** 5 ms crossfade between the old and new shape.
- **Phase offset:** an audio-rate parameter added to the read phase (`t = frac(phase + offset/360)`). Moving it continuously is phase modulation; it wraps.
- **Distribution:** lanes laid out linearly from lane 0 (position 0) to lane N−1 (position 1), with an equal-power crossfade between neighbours (−3 dB centre at N = 2). *Change from the plan:* linear layout instead of a ring, so position 0 and 1 are distinct edges (more intuitive at 2–8 lanes); a ring mode can be added later. Spread interpolates each component's position toward `c / (C − 1)`. Lane gains are interpolated across each quantum, so position moves don't zipper.
- **Headroom:** the target gain is `1 / Σ(active component amplitudes)` when that sum exceeds 1. Gain drops instantly (no overshoot) and recovers with a 150 ms time constant, interpolated per sample. It can be switched off, after which the output's safety clip shows the overload (tested).
- **Generator gain:** dB, audio-rate, −60 means silence.

### Original plan (kept for M2 reference)

**Structure.** C components (default 8, configurable 1–32). Each component is a slot in flat Float64Array state (phase, frequency, increment, BLEP state, noise filter state, position). One shared oscillator routine handles every component; there's no class per oscillator.

**Per-component parameters:** enable, solo, waveform (sine, triangle, saw, square, pulse, white, pink, fold, warp), frequency mode (absolute | ratio), frequency (log, 0.01 Hz to 0.45·fs), ratio (log, 1/64 to 64), ratio reference (enum: lower-numbered component), fine (±100 ct), amplitude (dB, −∞ to 0), phase offset (0–360°), pulse width or shape amount, FM source (enum: none, component k, external input), FM index, AM source, AM depth, AM offset, channel position, spread.

**Band-limiting**
- saw, square, pulse: **PolyBLEP** corrections at discontinuities (2-sample residual). Cheap, with roughly −40 to −60 dB aliasing suppression over the useful range.
- triangle: a leaky-integrated BLEP square (or PolyBLAMP), normalised by frequency.
- sine: a phase accumulator in double precision with `Math.sin` (fast enough at C ≤ 32; a 4096-point table with linear interpolation is the fallback if profiling demands it).
- above about 0.45·fs, periodic waveforms fade to silence (or to a sine for sine only) to avoid aliasing junk.
- **fold** (original shaping): a sine driven through a triangle-wave folder with a fold-amount parameter. This is a phase-distortion style folder, not an unbounded polynomial, so aliasing grows with the fold amount. That's documented and audible, and kept intentionally.
- **warp:** phase distortion of a sine (piecewise-linear phase remap by the shape amount).

**Noise:** white = PRNG uniform (−1..1) per sample, per component seed. Pink = Paul Kellet's refined 7-pole filter on white.

**Frequency resolution:** `f_k = (mode = absolute) ? f_abs : f_ref·ratio`, then `· 2^(fine/1200)`, then `· 2^(modulation in octaves)`, then clamped to (0, 0.49·fs]. References are resolved in component order. Because a reference must be lower-numbered, it's a single pass with no cycles.

**FM (audio rate):** linear through-zero FM: `inc = (f_k + I·f_mod·m[n]) / fs`, where m is the modulator component's output (from the *previous sample* when the source has a higher index, otherwise the current sample) or the external FM input. Negative frequencies run the phase backwards (through-zero). The index is modulatable at audio rate. The phase modulation option adds `β·m[n]` to the read phase instead.

**AM:** `y = x·(offset + depth·m[n])`. With offset 0 this is ring modulation.

**Mixing and level safety:** components sum into lane buses by their position (equal-power between adjacent lanes on the lane ring). Generator gain is then applied, followed by **automatic headroom**: a slow (~200 ms) gain computed from the sum of active component amplitudes, so it never exceeds about −1 dBFS before the limiter, plus a soft clip. A DC blocker runs on the output, because FM and AM can create DC.

**Randomisation strategy:** chooses among "harmonic" (integer ratios), "inharmonic" (irrational ratios), "cluster" (near-unison detune) and "spread" (wide log-uniform) families, with amplitudes drawn so total power stays constant.

---

## 3. Play [Ref §3] ✅ M2A

**As implemented**
- **Assets:** the main thread hashes the file (SHA-256, deduplication), stores the original bytes in IndexedDB, decodes (AIFF by our own parser; WAV at its header sample rate via an OfflineAudioContext at that rate, so nothing is resampled; other formats at the engine rate), computes a 2048-bucket min/max overview, and **transfers** the channel buffers to the engine. The runtime holds one copy, shared by every Play instance.
- **Rate:** speed (log 1/16–16, 30 ms smoothing, audio-rate buffer) × fileRate/engineRate.
- **Heads:** H (current) and F (fading). Seek, restart, loop wrap, start-after-finish and direction change copy H into F, move H, and equal-power crossfade (sin/cos) over X-fade ms (0.5–500 ms; at a loop wrap, at most half the loop's duration at the current rate). Reads are 4-point Hermite, then advance (sample-exact playback at speed 1, tested to 1e-6).
- **Loop:** when H crosses the loop's far edge it wraps inside (modulo the loop length) with the crossfade; F carries on past the edge while fading (post-wrap crossfade). A head starting before the loop plays into it. Loops shorter than 2 ms are ignored. Emits `loop-wrap`.
- **Reverse:** a boolean; switching crossfades between the two directions. *(Reference: signed rate through zero. Changed so reverse is an instant, click-free switch; a continuous through-zero rate can come with modulation.)*
- **Transport gate:** 6 ms fade on play/pause/stop; stop returns to the start position after its fade; end of file without loop stops and emits `play-stop`.
- **Scrub:** while dragging, H follows the pointer target through a 12 ms one-pole, so the sound has the drag's speed and direction (audible while paused).
- **Scan:** −1…1 of the file added to the read position (wraps), 40 ms smoothing, audio-rate: continuous position offset for modulation.
- **Channels:** engine lane l reads file channel l mod F (mono files feed every lane).
- **Telemetry:** position (0–1), playing, loaded, at 30 Hz.

### Original plan

**Asset model:** decoded once to planar float32 at the context rate, held in the runtime AssetTable, and shared by every instance through `attachAsset`. The UI uses precomputed peak overviews (min/max per 256/2048/16384-frame bins), computed during import.

**Playback head:** double-precision position, `pos += rate` per sample, with rate signed (reverse is a negative rate). Reads use 4-point Hermite interpolation (6-point Lagrange in the high-quality option). Rate is smoothed (one-pole in log magnitude; the sign change passes through zero smoothly, which gives tape-style reversal with no discontinuity).

**Discontinuity handling:** two read heads (A and B). Any jump (scrub, start-position change, loop-point move that strands the head, restart, position modulation steps) starts the new head at its target and equal-power crossfades A to B over `xfadeMs` (default 10 ms, range 0.5–100 ms).

**Looping:** `[loopStart, loopEnd]` in normalised file position. At a boundary the head wraps, with a **loop crossfade**: the last `L` frames before the loop end are crossfaded with the `L` frames before the loop start, using the second head. Very short loops (down to about 2 ms) clamp L to half the loop length. Boundary changes are smoothed, and if the head ends up outside the new loop, a crossfaded jump brings it back. Emits a `loop-wrap` event.

**Position modulation:** a `scan` parameter (normalised offset added to the read position, modulatable) moves the read point continuously, with Hermite interpolation. Large per-quantum jumps (more than 50 ms) automatically use the crossfade path.

**Transport:** play, pause (fade out, hold position), stop (fade out, return to start), restart (crossfaded jump to start), through `module/command`.

**Channel mapping:** file lanes F → engine lanes N with the module's map (duplicate, distribute or matrix). It doesn't assume stereo.

**Limitation (documented):** the rate changes pitch and time together. There's no time-stretching unless a later milestone adds it.

---

## 4. Band [Ref §4] ✅ M4

**As implemented** (`src/modules/processors/band/`, `src/audio/dsp/fft.ts`, `src/audio/dsp/pv.ts`).
- **STFT:** radix-2 complex FFT; size 256–4096 (config, default 2048); hop N/4; window hann / hamming / blackman / blackman-harris / triangle. WOLA with the same window for analysis and synthesis and a per-sample normaliser 1/Σw²(n + k·hop), which reconstructs **exactly for any window** (tested to 1e-6). **Latency = N** samples (43 ms at 2048/48 kHz); the dry path is delayed by N so Mix is coherent (tested: mix 50% of the identity path equals the delayed input).
- **Per frame, per channel:** analysis (magnitude, phase, true frequency from the phase advance) → **gate** (bins below — or, in "quiet" mode, above — a threshold relative to the frame's loudest bin are removed) → **blur** (M = α·M_prev + (1 − α)·M, α = blur^0.35) or **freeze** (magnitudes, true frequencies and phases held; phases keep turning) → **shift/stretch** with **identity phase locking** (each spectral peak moves its whole region to k·stretch + shift; levels kept, tested within 1.5 dB) → **gain curve** (`shape.ts`: band at Freq/Width with In/Out gains and a raised-cosine edge set by Softness; tilt dB/oct around 1 kHz; a periodic mask of Stripes per octave with Depth, Phase and automatic Drift) → **diffuse** (random phase offsets) → synthesis. With nothing moving, original phases are kept, so the identity path is exact.
- Parameters are read once per frame (every hop: ~94 Hz at 2048), all modulatable. The view draws the input and output spectra (128 log bins, sent only while visible) and the gain curve computed with the same `shape.ts`.
- *Differences from the plan below:* one shaping band (plus tilt and stripes) instead of up to 8 bands; no bin redistribution (permutation); an FFT-size change resets the STFT (a short gap) instead of running old and new in parallel; latency N rather than N − hop (an output hop is only complete after its last overlapping frame).

### Original plan

**STFT:** FFT size S ∈ {256, 512, 1024, 2048, 4096, 8192}, hop S/4 (75% overlap). The analysis window is user-selectable (Hann default; Blackman–Harris and others available). The synthesis window is matched so the summed squared window is constant, with a normalisation factor precomputed per window and hop. Weighted overlap-add (WOLA) reconstruction gives a perfect-reconstruction identity path (tested).

**Latency:** S frames (the input FIFO fills a frame before the first output). This is reported as `latencyFrames`. The dry path inside the module is delayed by the same amount, so dry/wet mixing is coherent.

**Spectral operations, in order:**
1. **Band shaping:** B shaping bands (default 4, up to 8), each with centre (log Hz), bandwidth (octaves), gain (dB, −∞ to +24) and shape (bell ↔ flat-top ↔ notch). Together they produce a per-bin gain curve, smoothed in time to avoid zipper noise. This makes arbitrary multi-region spectral shaping possible, not just a graphic EQ.
2. **Tilt:** dB per octave around a pivot.
3. **Spectral gate / emphasis:** per-bin magnitude threshold with ratio (attenuate or amplify bins above or below the threshold), giving spectral thinning or emphasis.
4. **Spectral shift (movement):** bins displaced linearly by Δ Hz (inharmonic) or scaled by a ratio (harmonic-ish), with phase-correct accumulation per bin (phase-vocoder style true-frequency estimation, so shifted partials stay stable).
5. **Smear:** per-bin magnitude recursion `M = α·M_prev + (1−α)·M_now` (temporal spectral blur). At α → 1 it becomes a **freeze**.
6. **Redistribution:** a magnitude-only permutation (bins swapped within a radius, deterministic per seed, interpolated over time).

**Resolution change:** a new STFT instance is built in `configure()`. Old and new run in parallel for one window length, and the outputs crossfade (equal-power) after their latencies are aligned.

**Visualisation:** the post-processing magnitude spectrum (log-binned to 256 points) is sent as an analysis frame at ≤ 30 Hz. The input spectrum is optional.

**Cost:** about 2·(S/hop) FFTs per hop per lane. At S=2048, 48 kHz and 2 lanes this is light. At 16 lanes or S=8192 it must be measured. Lanes run independently (per-lane module).

---

## 5. Pitch [Ref §5] ✅ M4

**As implemented** (`src/modules/processors/pitch/`). Pitch ratio r = Ratio × 2^((Transpose + Fine/100)/12).
| Mode | Algorithm | Latency | Measured |
|---|---|---|---|
| granular | two Hann-weighted (sin², cos²) read heads on a delay line, half a grain apart; phasor rate (1 − r)/grain. **WSOLA-style alignment:** when a head restarts (its weight is zero) its start delay is chosen by normalised cross-correlation with the other head over a 15 ms search, so the handover is phase-continuous; Jitter > 0 uses random offsets instead. Hermite reads | ≈ 2 + 15 ms + the grain position | pitch exact at −12…+12 st (< 0.2%), level within 1.5 dB |
| spectral | STFT (hop N/4, Hann) phase vocoder with identity phase locking (`pv.ts`): peaks and their regions moved to k·r + Shift; frequency scaling with duration kept | N (512–4096, default 2048) | pitch exact, level within 1.5 dB |
| shift | single-sideband frequency shifter: Niemitalo's Hilbert allpass pair (coefficients squared; 90° ± 0.7° from 30 Hz to 15 kHz at 48 kHz) and a quadrature oscillator, y = I·cos θ + Q·sin θ | < 1 ms | exact shift; mirror image suppressed > 30 dB |
Mode changes crossfade over 30 ms (both modes run during the fade; dry paths aligned to each mode's latency).

**Limitations:** granular: transients are doubled at large downward ratios, low-frequency material (below ~67 Hz, longer than the search window) aligns less well, and Jitter deliberately roughens. Spectral: transient smearing grows with FFT size; no formant preservation; latency is the FFT size. Shift: inharmonic by design; accuracy degrades below ~30 Hz. Ratio/Transpose/Fine act on granular and spectral; Shift Hz on spectral and shift. Parameters update once per quantum (2.7 ms).

### Original plan

Three modes, each with real processing and honest limits:

| Mode | Algorithm | Latency | Character |
|---|---|---|---|
| **Granular** (default) | two or more overlapping read heads on a delay line moving at `(1 − ratio)` relative speed, each windowed (Hann) over a grain of 20–200 ms. Optional jitter randomises grain start and per-grain pitch [random pitch variation] | ≈ grain length | low CPU, works at any ratio, characteristic grainy sound; quality improves with grain size |
| **Spectral** | phase-vocoder pitch scaling (identity phase locking, Laroche–Dolson), with formant handling planned as an option | FFT size (1024–4096) | cleaner on tonal material, smeared transients |
| **Shift (Hz)** | single-sideband frequency shifting: a Hilbert transformer (allpass-pair IIR, about 0.5° error from 20 Hz to 20 kHz) plus a complex oscillator. Shifts every partial by the same Hz amount | about 1 ms | inharmonic and non-musical [Ref §5.4]. Negative shifts allowed, and through zero |

**Parameters:** transpose (semitones, −48 to +48), fine (cents), ratio (0.125–8, log; linked to transpose: changing one updates the other's display, and ratio is the stored source of truth), shift Hz (−5000 to +5000), mode, grain size or FFT size, jitter, mix, gain. Pitch modulation is summed in octaves (ModDomain `octaves`).

**Limitation (documented):** granular mode produces amplitude modulation at the grain rate and phasing on tonal input. The spectral mode's quality depends on FFT size.

---

## 6. Time [Ref §6] ✅ M2A

**As implemented**
- **Lines:** one power-of-two circular buffer per lane, long enough for 2 × max time (taps can read at ratio 2), capped at 64 MB in total. Max time is a config (1, 2, 5, 10, 20, 30 s).
- **Taps:** 1–8 (config, default 4). Per tap: on, ratio (0.01–2 of Time), level (dB), position (equal-power across lanes, as Gain's pan law), feedback send (0–1). Lane gains are smoothed (15 ms).
- **Time behaviour:** *tape*: the kernel's time follows the parameter through a one-pole (Glide 5–3000 ms), so changes bend pitch; *jump*: a change of more than 0.2% starts a 30 ms equal-power crossfade between the old and new read positions.
- **Feedback loop per lane:** Σ(tap × send) → cross-feed from the previous lane (Cross 0–1; ping-pong at 2 channels) → TPT one-pole high-pass (Low cut) → one-pole low-pass (High cut) → 2 Schroeder allpasses (4.7 and 11.3 ms, gain 0.6 × Diffuse) → DC blocker (5 Hz) → saturator v/(1 + (v/1.5)⁴)^¼ with pre-gain 1 + 4·Drive (−0.3 dB at 0.5 with no drive; |out| < 1.5 always) → × Feedback (0–1.2) → written with the input, clamped to ±4. Tested: 30 s at 120% feedback, full drive and diffusion, loud input: peak < 8 and finite; decays once feedback is lowered.
- **Output:** dry·(1 − mix) + Σ taps·mix, × output gain. `reset()` (panic) clears lines and filter state.

*Differences from the plan below:* 8 taps not 16; tap times are ratios of one base time (one control moves the whole rhythm); sends 0–1; one-pole cuts instead of a resonant SVF; 2 allpasses; fixed neighbour cross-feed instead of a rotate amount; algebraic saturator instead of tanh (cheaper, same bound).

### Original plan

**Buffers:** one circular delay line per lane. The maximum delay is configurable (default 10 s), limited by a memory budget of about 64 MB across lanes (for example 32 lanes × 10 s × 48 kHz × 4 B = 61 MB). The UI shows the effective maximum.

**Taps:** T taps (default 4, up to 16; config). Each tap has time (log ms, 0.1 ms to max), level (dB), position (lane-ring position for distribution), feedback send (−1..1) and its own tap modulation.

**Interpolation:** 4-point Hermite reads. Delay-time changes support two behaviours (enum):
- **tape:** the delay time is slew-limited, giving smooth Doppler pitch shift. This is the default, and the creative option.
- **jump:** the time is snapped, with a 2-head equal-power crossfade (no pitch artefact).

**Feedback path:** Σ (tap · feedback send) → TPT SVF (mode LP/BP/HP/notch, cutoff log Hz, resonance) → optional diffusion (4 cascaded allpasses with a diffusion amount, for smearing) → DC blocker → saturating limiter (tanh, with drive set by a "character" parameter) → write head. Feedback can exceed unity (up to 1.2). The saturator bounds the loop's energy, so runaway output is impossible while dense, resonant self-oscillation stays possible [Ref §6.5]. A lane-rotate parameter routes lane i's feedback into lane (i+r) mod N (cross-channel feedback).

**Output:** dry/wet, output gain. Panic clears all lines.

---

## 7. Gain [Ref §7] ✅ M1B

**M2A:** balance is now an **equal-power** pan law, g = min(1, √2·cos(π/4·(1 − b·loc))) (centre unity, −5.3 dB at half travel, silent at the end). The view has a dB meter (−60…+6 dBFS, 1.5 s peak hold, readout).

**As implemented (M1B):** input gain (dB, per sample) → **width** (`x·w + mean·(1−w)`; w = 0 gives every lane the mean) → **rotate** (lane i → (i + r) mod N; changes crossfade over 8 ms) → **per-lane trim and mute** (`laneControls`, default 8; lane i uses control i mod count; gains interpolated across the quantum) → **balance** (lanes evenly on [−1, 1], g = 1 − max(0, −b·loc), interpolated across the quantum) → **output gain** (dB, per sample) → **invert** → **mix** with the untouched input. Unity settings pass audio through bit-exactly (tested to 1e-6). The level indicator is the card meter (the module's output peak per lane).

### Original plan

Input gain (dB), output gain (dB, −∞ to +24), per-lane gain (channel-variant group, dB), per-lane mute and invert, **balance/position** generalised to N lanes (equal-power position on the lane ring plus width, which reduces to pan or balance at N=2), and a dry/wet mix. All gains are linear-ramped per sample. The display shows dB with "−∞". Telemetry gives per-lane peak and RMS for its level indicator.

---

## 8. Comb [Ref §8] ✅ M4

**As implemented** (`src/modules/processors/comb/`). Per channel up to 8 voices, f_v = Freq × relation(v) (unison detuned by Spread, harmonic, odd, octaves, fifths, ratio × Interval^v, stretched (v+1)^Stretch) × channel detune (±Spread cents across channels). Delay d = sr/f (≥ 2 samples), read with 4-point Hermite interpolation **per sample from the audio-rate Freq buffer**, so frequency modulation is smooth.
- feedback comb: y = x + p·g·LP(y[n − d]); g = 10^(−3d/(T60·sr)) capped at 0.9995 (so |g·LP| < 1 always); LP = one-pole at Damping; p = ±1 (Polarity: negative resonates at odd multiples of f/2); the loop write passes a soft limit (linear below 1, bounded at ±2).
- feedforward comb: y = x + p·x[n − d] (notches); **Structure** blends ½·ff and the resonator; resonators are normalised by √(1 − g²) (constant broadband level).
- Voices weighted by Voice tilt (dB per voice), normalised by 1/√Σgain², and placed across channels with the equal-power law (Distribute); DC blocker on the wet path; Drive at the input.
- Measured: peaks at k·f (positive) and (k − ½)·f (negative) > 15 dB above the gaps; feedforward notches > 17 dB; T60 within 25%; 20 s at 30 s decay, +24 dB drive, 8 stretched voices and noise input: peak < 8, finite.
- *Differences from the plan:* no allpass dispersion stage; Decay sets one T60 for all voices (damping additionally shortens high partials).

### Original plan

**Structure:** per lane, K comb lines (default 4, up to 8). Each line has a frequency (log Hz, 10 Hz to 10 kHz → delay = fs/f) on its own fractional delay line with Hermite interpolation. Lines are organised by a **frequency-relationship** control: base frequency × (harmonic series | custom ratio | spread inharmonic), with a "stretch" exponent (partial k at f·k^stretch) for metallic inharmonicity.

**Resonance:** given as decay time T60 (ms to 30 s). Per-line feedback `g = 10^(−3·d / (T60·fs))`, with d the line's delay in samples, which guarantees |g| < 1. A **damping** one-pole low-pass in each loop (decay frequency dependent), a **polarity** switch (positive or negative feedback, giving odd-harmonic hollow tones) and an **allpass dispersion** stage (inharmonic stretching, like stiff strings) are added. Feedforward/feedback blend lets the module act as a notch comb or a resonator.

**Stability:** |g| < 1 plus damping ≤ 1 guarantees stability. A soft saturator on line outputs handles extreme input. Delay-time modulation uses the slewed (tape) path to avoid clicks.

---

## 9. Viz [Ref §9] ✅ M4

**As implemented** (`src/modules/analysis/viz/`). Pass-through (bit-exact). `process()` only copies audio and writes each channel into a ring (≈ 1 s + 4096 samples). The analysis runs in `writeTelemetry` at ≤ 30 Hz, **only while the view is mounted** (analysis subscription) and only for the selected **channel mode** (all channels, sum, side = (1 − 2)/2, or one channel):
- meters: peak, RMS, min, max over the samples since the last frame; correlation of channels 1 and 2;
- scope: window = Timebase (2–500 ms), optional rising-zero-crossing trigger (searched one window back), resampled to 512 points;
- spectrum: 4096-point Hann FFT, 256 log-spaced bins (peak within each bin, dB re a full-scale sine), smoothed between frames.
One Float32Array per frame (≈ 6 kB for 2 channels) is transferred. The view draws Scope, Waveform (peak envelope history kept on the main thread, ~10 s), Spectrum, Spectrogram (an ImageData scrolled one column per frame, on the main thread) and Meters (peak, RMS, clip latch, correlation) on the shared animation frame, with no React re-render per frame. **Freeze** (a modulatable parameter) stops new frames; the display holds.
- Measured: a frame costs < 3 ms on the audio thread in Node (budget 33 ms); drawing ~0.15 ms per frame in Chromium; accuracy: peak and RMS of a sine within 0.01, spectrum peak within 0.05 octave and 1.5 dB.

### Original plan

Viz is a pass-through module (audio in → audio out unchanged) with analysis taps.
- **Waveform / oscilloscope:** decimated min/max pairs over a configurable window (10 ms to 2 s), with an optional rising-edge trigger for a stable scope.
- **Spectrum:** 2048- or 4096-point Hann FFT, magnitude in dB, log-frequency binned to 512 points.
- **Spectrogram:** built in the UI from spectrum frames into a scrolling canvas (an ImageData ring). The engine keeps no history.
- **Meters:** per-lane peak, RMS and clip latch.
- **Freeze:** a UI-side freeze of the last frames. The engine keeps running.

Rates: ≤ 30 Hz frames, only while the module is visible (subscription-based).

---

## 10. Agitation [Ref §10] ✅ M3B

**As implemented** (`src/modules/modulators/agitation/`). Output −1..1, evaluated once per quantum per instance:
`trajectory (mode) → Shape → Range → × Amplitude`.

**Shared source parameters** (append-only order): Mode, Rate (log 0.01–50 Hz), Amplitude (`depth`), Smoothness, Variability, Distribution, Shape (`bias`), Randomness, Range, Seed.
**Per instance** (one per connection, plus the source's own preview): its own xoshiro128** stream, value, glide endpoints and progress, interval length, four OU states, filter state, burst/hold state, rate walk, phase and rate ×, and the restart generation it was seeded for.

| Mode (UI label) | Trajectory |
|---|---|
| smooth wander | Ornstein–Uhlenbeck, θ = 2π·rate, stationary sd ≈ 0.45, then a one-pole (Smoothness) |
| random walk | step ∝ √(rate·dt), reflected at ±1 |
| interpolated random | new target every 1/rate·(1 ± 0.9·Variability) s, eased between linear and smoothstep by Smoothness; Phase = progress into the first interval |
| noise | random values through a one-pole at `rate`, gain-normalised |
| slow drift | four OU processes at rate, rate/4, rate/16, rate/64, weighted 1/(k+1) |
| intermittent | alternating holds and bursts (fast OU) of random length (Variability) |
| rapid agitation | Poisson jumps of random size, fast decay, fine jitter |
| variable rate | interpolated random whose rate random-walks ±2 octaves (Variability) |

- **Randomness:** how far each new random step departs from the current value. New targets are `cur + r·(draw − cur)` (interpolated, noise, variable rate); diffusion and jump sizes scale with `0.15 + 0.85·r` (wander, walk, drift, intermittent, agitation). 100% = independent values; low = small, correlated steps.
- **Distribution:** uniform, gaussian (Irwin–Hall), bimodal (two clusters near ±0.6), heavy-tailed (folded Cauchy).
- **Shape:** output `sign(x)|x|^(2^(−2·shape))`: − rounds toward the centre, + pushes toward the extremes.
- **Range:** bipolar −1…1, positive 0…1, negative −1…0 (before Amplitude).
- **Seed:** instance seed = mix(Seed, connection seed), so with any Seed ≥ 1 every destination's trajectory is reproducible (and distinct from the others); Seed 0 = free (fresh entropy at each start). Changing Seed or pressing Restart (command `restart`) re-seeds every instance and the preview at the next step. Default Seed 1, so patches are reproducible unless you choose otherwise.
- Nothing is periodic: there's no table and no fixed period; the PRNG period is 2¹²⁸ − 1.

*Differences from the reference:* rate floor 0.01 Hz (not 0.001); "range" is a choice of output range rather than a separate excursion (Amplitude scales).

### Original plan

**Shared source parameters:** mode, rate (log 0.001–50 Hz), amplitude, smoothness, variability, randomness, shape, range, distribution (uniform | gaussian | bimodal | heavy-tail), seed.

**Per-connection instance state:** a PRNG, the current value, target(s), velocity, a phase accumulator, a rate-walk state and an intermittency state.

| Mode | Trajectory (per instance) |
|---|---|
| wander | Ornstein–Uhlenbeck process (mean-reverting Brownian motion). Smoothness = reversion time, rate = noise bandwidth |
| walk | bounded random walk with reflecting boundaries, step size set by rate |
| glide | interpolated random values: new targets at stochastic intervals (rate ± variability), approached with cubic Hermite easing (smoothness = ease fraction) |
| noise | band-limited noise: filtered white, with cutoff set by rate. Nearly audio-rate jitter |
| drift | 1/f-ish: sum of 4 octave-spaced OU processes. Very slow, never visibly periodic |
| pulse-rate | the rate itself random-walks (variability = how far), driving a glide trajectory |
| intermittent | Poisson-distributed bursts of motion separated by holds (randomness = burst probability, shape = burst length) |
| agitate | fast, spiky jitter: heavy-tailed jumps with fast decay, for nervous micro-motion |

**Distribution** shapes the target draws. **Shape** biases toward centre or extremes. **Range** limits the excursion. The output is −1..1 (bipolar native). Nothing is periodic: there's no fixed-length table and every draw comes from the PRNG stream, so the stream doesn't repeat within any practical duration (the xoshiro128** period is 2¹²⁸ − 1).

**Reproducibility:** with "reproducible" on, instance seeds derive from the patch seed plus the connection seed, and the same patch gives identical trajectories after a reload or reset.

---

## 11. Control [Ref §11] ✅ M3B

**As implemented:** `value → Smoothing (shared one-pole) → Mapping(Scaling) → lerp(Min, Max) → Polarity → + Offset → clamp`.
- **Mapping** (`map.ts`, shared by kernel and view): linear (with a power bend `u^(2^(2c))`), exponential `(e^(a·u) − 1)/(e^a − 1)`, a ∈ 1…8; logarithmic `ln(1 + a·u)/ln(1 + a)`; S-curve `½ + ½·tanh(k(u − ½))/tanh(k/2)`, k ∈ 2…14; steps (2…16 levels). **Scaling** (−1…1) sets each curve's strength.
- **Min/Max** in 0…1 (Min > Max inverts). **Polarity** unipolar 0…1 or bipolar −1…1 (Value ½ = centre); the source's native polarity follows this parameter at run time (`ModOutputSpec.polarityParam`), so connections convert correctly. **Offset** −1…1, then clamped to the output range.
- Destination-specific scaling and mapping are the connection's: one Control can raise a frequency by octaves, a gain by dB, shorten a delay time in octaves, darken a filter, speed up an Agitation and step a playback rate, each with its own amount, curve and mapping.
- Not built: MIDI learn, XY pad.

### Original plan

Source parameters: macro value (0..1), minimum, maximum (the source output range), scaling curve, polarity, smoothing time. The source output is `curve(lerp(min, max, value))`. All per-destination shaping (amount, offset, curve, range, smoothing, mode) lives on the connections. Optional extensions: Web MIDI CC learn, and a pointer XY pad driving two macros.

---

## 12. Peak [Ref §12] ✅ M3B

**Envelope** (per instance): attack (0.5 ms–10 s, log; full-scale rise time) → hold → decay (time from the peak to Sustain) → sustain for Gate (there's no held gate input) → release (time from the current level to zero) × **Peak level**. **Shape** (−1…1) bends the whole contour: `level^(2^(2·shape))`. **Variation** scales every stage time by `1 ± 0.5·variation`, drawn per instance at each trigger.

**Retrigger:** restart (from zero), legato (rise from the current level, no jump), ignore (triggers during a running envelope are ignored).

**Trigger sources** (events; nothing is polled):
| Source | How |
|---|---|
| user | Trigger button → module command `trigger`; fires every instance (ignores Probability) |
| audio | the **Trig** sidechain input (any audio output can be wired to it). Envelope follower (instant attack, 25 ms release) against a threshold of −60·Sensitivity dBFS. Re-arms 6 dB below the threshold, or 12 dB below the burst's peak, in which case the next onset must rise 6 dB above the re-arm level; plus a Hold-off time. The analysis runs in the audio pass; the trigger acts at the next quantum (2.7 ms) |
| module events | `config.listen` = a module ID, `config.listenEvent` = an event kind or any. Play emits `loop-wrap` and `play-stop` (`ModuleDescriptor.events`). The runtime forwards a module's emitted events right after it runs |
| modulation | the **Trig in** parameter: a rise through 0.6 after being below 0.4 fires. Connect any modulator to it (Agitation, Control, another Peak) |
| clock | per instance: own phase, rate × the connection's Rate ×, jitter (±0.9·Jitter of a period) |
Every trigger except the button passes each instance's own **Probability** draw, so one Peak can fire its destinations in related but different rhythms.

**Source telemetry:** follower level, threshold, shared trigger count, audio on (drawn as the input meter and the trigger flash).

*Not built:* ignore/cycle-while-held modes (no held gate input yet), per-stage curves, per-lane triggering (M6).

### Original plan

**Envelope:** stages attack → hold → decay → sustain level → release (release starts on gate-off, or immediately in one-shot mode). Per-stage curve shape (log ↔ linear ↔ exp) and peak level. Times are log-mapped (0.1 ms to 60 s).

**Retrigger modes:** restart (from 0), legato (from the current value, no reset), ignore-while-active, and cycle (it loops while the trigger is held).

**Triggers:** `TriggerSourceRef` list: user (button or keyboard), internal clock (rate plus probability plus jitter), module events (Play loop-wrap, clip and so on), audio sidechain (envelope follower → threshold with hysteresis plus hold-off time, set by sensitivity) and modulation sources (threshold crossings, by rising, falling or both edges). Triggers are delivered as events, with no polling.

**Per-connection instance:** independent envelope state plus an optional per-instance **variation** (seeded random scaling of stage times, ±%), so one Peak can drive several destinations with related but distinct contours. Per-channel connections trigger per lane when the trigger source is per-lane (audio sidechain).

---

## 13. Modulation mathematics ✅ M3

As built: ARCHITECTURE §7.2–7.3 and `src/core/modulation/math.ts`. Additions to the original table: connection **mappings** override the parameter domain (normalised, linear in physical units, log in octaves); **absolute** connections blend weighted targets with the nominal; clamping returns exact bounds; wrap and fold act in the parameter's domain; discrete parameters quantise with hysteresis.

### Original plan

See ARCHITECTURE.md §4.2 and §7.2–7.3 for the canonical formulas. Domain conversions:

| ModDomain | toDomain(p) | fromDomain(d) | typical span |
|---|---|---|---|
| normalized | n(p) | p(n) | 1.0 |
| octaves | log2(p) | 2^d | 4–8 octaves |
| decibels | p (already dB) | d | 24–48 dB |
| physical | p | d | parameter-specific (pan 2.0, phase 360°) |
| stepped | n(p) | round(p(n)) | 1.0 |

Range policy: `clamp` by default, `wrap` for phase and position, `fold` optional for creative bounce.

---

## 14. Audio safety ✅ M1A

Output stage, per quantum, on the M hardware lanes after the N→M map:
1. **DC blocker** (above), toggleable.
2. **Gain chain:** master gain × mute × transport gate × structural gate × panic gate, each a linear `GainRamp` (master 20 ms, mute 10 ms, transport 30–40 ms, structural 8 ms, panic release user-set). Per-sample only while a ramp is moving, otherwise one scalar multiply.
3. **Clip detection:** any |x| > 1 before the limiter sets that lane's bit in `clipped`.
4. **Peak limiter** (linked across lanes, no look-ahead): per sample, `target = peak > c ? c/peak : 1`, and `g = min(target, 1 − (1−g)·r)` with `r = e^(−1/(release·fs))`. Instant attack makes the ceiling exact sample by sample. An earlier draft let the release overshoot on sustained input; the `min` fixes that, and a test covers it. Its cost: on hard limiting, the gain changes within one sample (audible as distortion only when pushed). Minimum gain is reported as `limiterReductionDb`. Defaults: ceiling −1 dBFS, release 150 ms.
5. **Final clip and scrub:** `x > 1 → 1`, `x < −1 → −1`, NaN → 0.
6. **Meters** on the final output.

Panic: the safety GainNode is set to 0 at `currentTime` (main thread), the engine output gate is set to 0 immediately, and every kernel is reset; release fades in. Per-module guards: an exception or a non-finite output quarantines the module. Feedback safety arrives with Time and Comb. See ARCHITECTURE.md §9.

Measured (Node runtime tests and Chromium): 0 dB sine plus 6 dB master is limited to 0.8913 (−1.00 dBFS) with clip flags set; panic gives exact zeros from the next quantum; the DC blocker leaves less than 0.001 residual offset after 2 s of a 0.5 step.

---

## 15. Granular processing

Within the specified module set, granular processing appears in the Pitch granular mode (§5). The engine design (multi-head reads on shared assets, per-grain PRNG streams) lets a dedicated granular generator using Play assets be added later as a new module, with no architectural change.

---

## 16. Test Signal (engine verification source) ✅ M1A

This isn't one of the instrument's modules. It exists to verify the engine and is replaced by Gen.
- **Sine:** double-precision phase accumulator, `sin(2π·φ)`. Frequency is read per sample from the smoothed audio-rate buffer (log-domain smoothing, 30 ms), so sweeps are click-free. Measured accuracy: 1000.00 Hz ± 0.05 Hz over 0.5 s at 48 kHz.
- **Noise:** white, uniform in [−1, 1), with an independent xoshiro128** stream per lane (seeded from the module seed), so lanes are decorrelated.
- **Waveform switch:** 5 ms linear crossfade between the old and new waveform, so an enum parameter doesn't click.
- **Level:** dB parameter (−60 = silence), smoothed linearly in dB, converted per sample.
- **State:** phase is serialisable.

## 17. Per-channel values and the Channels module ✅ M6

- **Per-channel value of a parameter:**
  - The lane value is `fromSpace(space(shared effective) + d_lane)`, with `space` = log2 for octave-domain parameters (frequency, time) and identity otherwise.
  - `d_lane` is the difference between the lane's modulated value (shared accumulators plus the lane's own accumulators plus its static offset, in normalised units) and the shared modulated value. It is smoothed per quantum with τ = 8 ms.
  - Audio-rate reads interpolate `d_lane` linearly across the quantum (ratio interpolation for log parameters).
  - Discrete parameters round. Results are clamped to the parameter range.
  - Measured:
    - Gen gain offsets land within 0.2 dB of the mapped value
    - a Pitch shift offset of +110 Hz measures 440 Hz on that channel with 330 Hz on the other
    - Comb per-channel tuning rings at 200 Hz and 300 Hz on two channels
    - live offset changes are smoothed (max step < 0.08)
- **Channel-scoped modulation:** selected channels only, measured at less than 0.2 dB of movement on the others. Independent per-channel instances measure envelope correlations below 0.8 between channels (a shared instance gives 0.999 or more), and they reproduce exactly from the patch.
- **Channels placement:**
  - Fold gain is 1/√k (fold), 1/k (average) or 1 (sum) for a source made of k lanes.
  - Ring position of source k: `Spread · k · M / K + Rotate · M` (in lanes, wrapping), with an equal-power split `cos(πf/2)`, `sin(πf/2)` between the two neighbouring lanes.
  - Each placement keeps unit power per copy (tested for every layout, K ∈ {1,2,3,8,16}, M ∈ {1,…,32}).
  - Halfway between two channels both sit 3 dB down and the power sum is kept (measured within 1%).
  - A fast modulated rotation across 8 channels gives max step < 0.1 (no clicks).

## 18. DSP limitations at 1.0.0 (summary)
Each module's section above has the detail; this is the list to check before relying on a behaviour.

| Area | Limitation |
|---|---|
| Gen | No audio-rate FM/AM/PM between components or from a sidechain (planned, Ref §2.8–2.9); no solo. Triangle anti-aliasing is 2-point PolyBLAMP (modest). |
| Play | No time-stretching (speed changes pitch and duration together). Reverse is a crossfaded switch, not a rate through zero. Linear rather than 6-point interpolation. Files with more channels than the bus wrap. |
| Time | Up to 8 taps at ratios of one base time; 64 MB memory budget can shorten the maximum time on wide buses; one-pole filters in the loop; per-channel time scales a shared clock. |
| Band | One shaping band plus tilt and stripes; parameters update once per FFT hop; FFT-size latency; an FFT-size change briefly gaps the sound. |
| Pitch | Granular doubles transients at large downward ratios; spectral smears transients and has FFT-size latency; no formant preservation; shift mode degrades below ~30 Hz. |
| Comb | No dispersion allpass; voices above 0.45 × sample rate are silent. |
| Modulation | All sources are control-rate (375 Hz at 48 kHz), interpolated per sample: modulation above ~100 Hz is smoothed. Per-channel modulation is smoothed over 8 ms. Trajectories restart from their seeds after a reload (reproducible, not continued). Only "sum" combining. |
| Graph | No latency compensation between parallel branches with different FFT latencies. Feedback loops are refused in the UI. |
| Multichannel | Bus ≤ 32 channels (Chromium's limit per node/context). Real-time output beyond the device's channel count folds by the output map. |
| Output | Limiter and DC blocker on the master; the CPU meter is a coarse estimate. |
| Recording/export | Recordings are made at the context's sample rate; other rates are produced by resampling at export. WAV ≤ 4 GiB (no RF64). |
