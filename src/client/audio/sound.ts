/**
 * Sound in the browser with the Web Audio API.
 *
 * Music: "Cozy Game Loop" (src/client/art/audio/cozy-game-loop.mp3, from the
 * owner's own file), looped without a gap. It ships with the client and is read
 * from the app's own webview domain, which Devvit allows. If it cannot be read,
 * the old generated tune plays instead: a music-box voice wandering over a
 * pentatonic scale above slow pad chords. Effects and the sea are synthesised.
 */
import loopUrl from '../art/audio/cozy-game-loop.mp3';

type Fx = 'tap' | 'place' | 'remove' | 'rotate' | 'coin' | 'spend' | 'open' | 'done' | 'error' | 'plip' | 'bite';

const KEY = 'islands.muted';
const A4 = 440;
const hz = (semitonesFromA4: number): number => A4 * 2 ** (semitonesFromA4 / 12);
/** C major pentatonic over two octaves, as semitones from A4 (C4 = -9). */
const SCALE = [-9, -7, -5, -2, 0, 3, 5, 7, 10, 12, 15];
/** Pad chords as scale-free semitone sets (C, Am, F, G), one every two bars. */
const CHORDS = [
  [-21, -14, -5],
  [-24, -12, -9],
  [-28, -16, -9],
  [-26, -14, -7],
];

/** `musicNotes` counts music played: notes of the generated tune, or half-seconds of the track. */
export type SoundState = { started: boolean; muted: boolean; running: boolean; musicNotes: number; fxPlayed: number; track: 'loading' | 'playing' | 'failed' | null };
/** How loud the track sits under the effects (the generated tune was much quieter at the source). */
const TRACK_LEVEL = 0.42;

const createSound = () => {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let musicBus: GainNode | null = null;
  let fxBus: GainNode | null = null;
  let timer = 0;
  let nextNote = 0;
  let nextChord = 0;
  let chordIndex = 0;
  let degree = 4;
  let musicNotes = 0;
  let fxPlayed = 0;
  let surfaceNoise: AudioBuffer | null = null;
  let track: 'loading' | 'playing' | 'failed' | null = null;
  let trackSince = 0;
  let muted = false;
  try {
    muted = window.localStorage.getItem(KEY) === '1';
  } catch {
    /* private mode: sound starts on */
  }

  /** A struck, bell-like note: two partials with a fast attack and a long soft tail. */
  const pluck = (c: AudioContext, out: AudioNode, freq: number, when: number, level: number, length = 1.6): void => {
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(level, when + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, when + length);
    g.connect(out);
    for (const [mult, amp, type] of [
      [1, 1, 'sine'],
      [2, 0.28, 'sine'],
      [3.01, 0.08, 'triangle'],
    ] as const) {
      const o = c.createOscillator();
      const og = c.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq * mult, when);
      og.gain.value = amp;
      o.connect(og).connect(g);
      o.start(when);
      o.stop(when + length + 0.05);
    }
  };

  /** A slow warm chord: detuned triangles through a low-pass, swelling in and out. */
  const pad = (c: AudioContext, out: AudioNode, notes: readonly number[], when: number, length: number): void => {
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(0.05, when + length * 0.35);
    g.gain.linearRampToValueAtTime(0.0001, when + length);
    filter.connect(g).connect(out);
    for (const n of notes)
      for (const detune of [-6, 6]) {
        const o = c.createOscillator();
        o.type = 'triangle';
        o.frequency.value = hz(n);
        o.detune.value = detune;
        o.connect(filter);
        o.start(when);
        o.stop(when + length + 0.1);
      }
  };

  /** The sea: filtered noise that swells like slow waves. Runs for as long as the context lives. */
  const sea = (c: AudioContext, out: AudioNode): void => {
    const seconds = 4;
    const buffer = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      // Brown-ish noise: soft, no hiss.
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = last * 3.2;
    }
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 520;
    filter.Q.value = 0.5;
    const g = c.createGain();
    g.gain.value = 0.05;
    const lfo = c.createOscillator();
    const depth = c.createGain();
    lfo.frequency.value = 0.11;
    depth.gain.value = 0.035;
    lfo.connect(depth).connect(g.gain);
    src.connect(filter).connect(g).connect(out);
    src.start();
    lfo.start();
  };

  const schedule = (): void => {
    if (!ctx || !musicBus) return;
    const c = ctx;
    const horizon = c.currentTime + 0.6;
    while (nextChord < horizon) {
      pad(c, musicBus, CHORDS[chordIndex % CHORDS.length], nextChord, 7.4);
      chordIndex++;
      nextChord += 6.4;
    }
    while (nextNote < horizon) {
      // Mostly steps, now and then a leap; rests leave the tune room to breathe.
      const rest = Math.random() < 0.22;
      if (!rest) {
        const move = Math.random() < 0.75 ? (Math.random() < 0.5 ? -1 : 1) : Math.random() < 0.5 ? -3 : 2;
        degree = Math.min(SCALE.length - 1, Math.max(0, degree + move));
        pluck(c, musicBus, hz(SCALE[degree]), nextNote, 0.11);
        if (Math.random() < 0.18) pluck(c, musicBus, hz(SCALE[Math.max(0, degree - 2)]), nextNote + 0.02, 0.05);
        musicNotes++;
      }
      nextNote += [0.4, 0.4, 0.8, 0.8, 1.2][Math.floor(Math.random() * 5)];
    }
  };

  /** The generated tune: the fallback when the track cannot be read. */
  const startTune = (c: AudioContext): void => {
    nextNote = c.currentTime + 0.6;
    nextChord = c.currentTime + 0.2;
    timer = window.setInterval(schedule, 200);
    schedule();
  };

  /** Where the music itself starts and ends: MP3 pads each end with a few silent frames, which would stutter at the loop. */
  const audibleSpan = (buffer: AudioBuffer): [number, number] => {
    const data = buffer.getChannelData(0);
    let first = 0, last = data.length - 1;
    while (first < last && Math.abs(data[first]) < 1e-4) first++;
    while (last > first && Math.abs(data[last]) < 1e-4) last--;
    return [first / buffer.sampleRate, (last + 1) / buffer.sampleRate];
  };

  const playTrack = async (c: AudioContext): Promise<void> => {
    track = 'loading';
    try {
      const res = await fetch(loopUrl);
      if (!res.ok) throw new Error('Music file ' + res.status);
      const buffer = await c.decodeAudioData(await res.arrayBuffer());
      if (ctx !== c || !master) return;
      const [from, to] = audibleSpan(buffer);
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = from;
      src.loopEnd = to;
      const level = c.createGain();
      level.gain.setValueAtTime(0.0001, c.currentTime);
      level.gain.exponentialRampToValueAtTime(TRACK_LEVEL, c.currentTime + 2.5);
      src.connect(level).connect(master);
      src.start(c.currentTime, from);
      track = 'playing';
      trackSince = c.currentTime;
    } catch (error) {
      console.warn('Background music could not be read; playing the generated tune', error);
      track = 'failed';
      if (ctx === c) startTune(c);
    }
  };

  const start = (): void => {
    if (ctx) {
      if (ctx.state === 'suspended') void ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const c = new Ctor();
    ctx = c;
    master = c.createGain();
    master.gain.value = muted ? 0 : 0.9;
    master.connect(c.destination);
    musicBus = c.createGain();
    musicBus.gain.value = 0.8;
    fxBus = c.createGain();
    fxBus.gain.value = 0.9;
    // A short echo gives the music box some air.
    const delay = c.createDelay(1);
    delay.delayTime.value = 0.42;
    const feedback = c.createGain();
    feedback.gain.value = 0.28;
    const wet = c.createGain();
    wet.gain.value = 0.35;
    musicBus.connect(master);
    musicBus.connect(delay);
    delay.connect(feedback).connect(delay);
    delay.connect(wet).connect(master);
    fxBus.connect(master);
    sea(c, master);
    void playTrack(c);
  };

  const tone = (freq: number, at: number, length: number, level: number, type: OscillatorType = 'sine', slideTo?: number): void => {
    if (!ctx || !fxBus) return;
    const when = ctx.currentTime + at;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, when);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, when + length);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(level, when + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, when + length);
    o.connect(g).connect(fxBus);
    o.start(when);
    o.stop(when + length + 0.05);
  };

  const play = (fx: Fx): void => {
    if (!ctx || muted) return;
    fxPlayed++;
    switch (fx) {
      case 'plip':
        tone(680, 0, .10, .078, 'sine', 255);
        break;
      case 'bite':
        tone(420, 0, .16, .14, 'sine', 112);
        tone(690, .10, .12, .09, 'sine', 230);
        break;
      case 'tap':
        tone(880, 0, 0.07, 0.08, 'triangle');
        break;
      case 'place':
        // A soft "pop": a quick drop, then a bright ping as it settles.
        tone(520, 0, 0.16, 0.22, 'sine', 180);
        tone(hz(3), 0.09, 0.4, 0.12);
        break;
      case 'remove':
        tone(300, 0, 0.2, 0.16, 'sine', 110);
        break;
      case 'rotate':
        tone(420, 0, 0.12, 0.1, 'triangle', 640);
        break;
      case 'coin':
        tone(hz(15), 0, 0.3, 0.16);
        tone(hz(19), 0.07, 0.45, 0.16);
        break;
      case 'spend':
        tone(hz(7), 0, 0.2, 0.13);
        tone(hz(3), 0.09, 0.3, 0.13);
        break;
      case 'open':
        tone(hz(-2), 0, 0.3, 0.1);
        tone(hz(3), 0.07, 0.4, 0.1);
        break;
      case 'done':
        // Two warm notes that settle, low and unhurried: something new stands on the island.
        tone(hz(-9), 0, 0.9, 0.1);
        tone(hz(-2), 0, 0.9, 0.07);
        tone(hz(3), 0.16, 1.1, 0.1);
        tone(hz(7), 0.16, 1.1, 0.06);
        break;
      case 'error':
        tone(196, 0, 0.16, 0.12, 'triangle');
        tone(165, 0.12, 0.24, 0.12, 'triangle');
        break;
    }
  };

  function splash(strength: number): void {
    if (!ctx || !fxBus || muted) return;
    if (!surfaceNoise) {
      surfaceNoise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .5), ctx.sampleRate);
      const samples = surfaceNoise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const at = ctx.currentTime, duration = .17 + .18 * strength;
    const source = ctx.createBufferSource(), wash = ctx.createBiquadFilter(), gain = ctx.createGain();
    source.buffer = surfaceNoise;
    wash.type = 'bandpass'; wash.Q.value = .55;
    wash.frequency.setValueAtTime(1600, at); wash.frequency.exponentialRampToValueAtTime(520, at + duration);
    gain.gain.setValueAtTime(.0001, at); gain.gain.exponentialRampToValueAtTime(.14 * strength, at + .027);
    gain.gain.exponentialRampToValueAtTime(.0001, at + duration);
    source.connect(wash).connect(gain).connect(fxBus); source.start(at); source.stop(at + duration);
  }

  // While a piece is being made: a mallet on wood, two soft knocks and a pause. It can go on for a minute,
  // so it stays low and sparse and never climbs a scale.
  let craftTimer = 0;
  let craftStep = 0;
  const craft = (on: boolean): void => {
    window.clearInterval(craftTimer);
    craftTimer = 0;
    if (!on || !ctx || muted) return;
    craftStep = 0;
    const knock = (at: number, pitch: number, level: number): void => tone(pitch, at, 0.09, level, 'triangle', pitch * 0.62);
    const tick = (): void => {
      if (!ctx || muted) return;
      // Every other bar the second knock lands a little lower, as a hand at work does.
      const lower = craftStep % 2 === 1;
      knock(0, 236, 0.07);
      knock(0.21, lower ? 198 : 222, 0.05);
      craftStep++;
    };
    tick();
    craftTimer = window.setInterval(tick, 1500);
    fxPlayed++;
  };

  return {
    /** Call from a user gesture: browsers only let sound start then. */
    start,
    splash,
    craft,
    isCrafting: (): boolean => craftTimer !== 0,
    play,
    setMuted: (on: boolean): void => {
      muted = on;
      try {
        window.localStorage.setItem(KEY, on ? '1' : '0');
      } catch {
        /* not saved */
      }
      if (ctx && master) master.gain.setTargetAtTime(on ? 0 : 0.9, ctx.currentTime, 0.08);
    },
    isMuted: (): boolean => muted,
    state: (): SoundState => ({ started: ctx !== null, muted, running: ctx?.state === 'running', fxPlayed, track,
      musicNotes: track === 'playing' && ctx ? Math.floor((ctx.currentTime - trackSince) * 2) : musicNotes }),
    dispose: (): void => {
      window.clearInterval(timer);
      void ctx?.close();
      ctx = null;
    },
  };
};

export const sound = createSound();
