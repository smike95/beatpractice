/**
 * The playhead of the waveform. The core reports the position about 30 times a second, at uneven intervals; drawn as it comes, the playhead
 * and the scrolling waveform move in jerks. This object carries the position on between the reports, at the speed of the playback,
 * and corrects itself softly when the next report arrives. A real jump (a click on the waveform, the end of a loop) is taken at once.
 */
export class PositionSmoother {
  private pos = 0;           // song seconds at time `t`
  private t = 0;             // performance.now() of that
  private advancing = false; // the position is moving (not at a stop, not during a count-in)
  private prev = 0;
  private rate = 1;

  /** Called with every report of the core. */
  update(position: number, playing: boolean, rate: number, nowMs: number): void {
    const moved = position - this.prev;
    this.prev = position;
    this.rate = rate > 0 ? rate : 1;
    if (!playing) { this.pos = position; this.t = nowMs; this.advancing = false; return; }
    if (moved > 1e-5 && moved < 2) {                       // a normal step forward
      if (this.advancing) {
        const predicted = this.pos + ((nowMs - this.t) / 1000) * this.rate;
        const err = position - predicted;
        this.pos = Math.abs(err) < 0.2 ? predicted + err * 0.3 : position;   // small difference: absorbed gradually; big: a real jump
      } else this.pos = position;
      this.t = nowMs; this.advancing = true;
    } else {                                               // no movement (count-in, buffering) or a jump (seek, loop): take it as it is
      this.pos = position; this.t = nowMs; this.advancing = false;
    }
  }

  /** The position to draw now. `loopEnd`: the end of the active loop (the playhead must not run past it before the core wraps around). */
  at(nowMs: number, limit?: { loopEnd?: number | null; duration?: number }): number {
    if (!this.advancing) return this.pos;
    let p = this.pos + ((nowMs - this.t) / 1000) * this.rate;
    if (limit?.loopEnd != null && p > limit.loopEnd && this.pos <= limit.loopEnd) p = limit.loopEnd;
    if (limit?.duration && p > limit.duration) p = limit.duration;
    return p;
  }
}
