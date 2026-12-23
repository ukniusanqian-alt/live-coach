// 所有时刻使用同一条秒数轴。摄像头按实时时钟，录像按原片进度。
// 已结束的组与当前草稿分开；歇息时仍可纠正刚刚结束的组。
const seconds = n => Math.max(0, Math.round(n * 1000) / 1000);
const manualRep = end => ({
  manual: true, start: null, end, up: null, down: null, top: null,
  bottom: null, full: null, side: null
});

export class Training {
  constructor(name, moves, epoch, index = 0, replay = false) {
    this.plan = name;
    this.moves = moves;
    this.epoch = epoch;
    this.index = index;
    this.replay = replay;
    this.rows = [];
    this.clear();
  }

  get item() { return this.moves[this.index]; }
  get number() { return this.rows.filter(r => r.moveIndex === this.index).length + 1; }
  get round() {
    const rounds = this.item.rounds;
    return rounds[Math.min(this.number, rounds.length) - 1];
  }
  get timed() { return this.round.unit === '秒'; }

  clear() {
    this.live = null;
    this.rest = null;
    this.done = false;
    this.cue = '';
    this.targetSaid = false;
  }

  begin(t) {
    if (this.live) {
      this.live.start = Math.min(this.live.start, t);
      return;
    }
    this.clear();
    this.live = {start: t, reps: [], offset: 0};
  }

  count(hold) {
    if (!this.live) return 0;
    if (!this.timed) return this.live.reps.length;
    return Math.max(0, Math.floor((hold ?? 0) + this.live.offset));
  }

  // 新组一开始，实际休息由两个相邻组的起止时刻计算，不拿计划秒数填充。
  close(end, hold, restSeconds) {
    if (!this.live) return null;
    const {start, reps, offset} = this.live;
    const count = this.count(hold);
    if (!count) {
      this.clear();
      return null;
    }
    const prev = this.rows.at(-1);
    const iso = s => new Date(this.epoch + s * 1000).toISOString();
    const row = {
      plan: this.plan, move: this.item.name, moveIndex: this.index,
      round: this.number, label: this.round.label, goal: this.item.sets,
      target: this.round.target, unit: this.round.unit, count, reps,
      seconds: this.timed ? seconds(hold + offset) : null,
      correction: offset, cue: this.cue,
      start: seconds(start), end: seconds(end), duration: seconds(end - start),
      startedAt: iso(start), endedAt: iso(end),
      restBefore: prev ? seconds(start - prev.end) : null
    };
    this.rows.push(row);
    this.clear();
    this.rest = {row, until: end + restSeconds};
    if (!this.replay && row.round >= this.item.rounds.length) {
      if (this.index + 1 < this.moves.length) this.index++;
      else this.done = true;
    }
    return row;
  }

  adjust(delta, t, hold) {
    const row = this.rest?.row;
    if (row) {
      // 不让一组变成零次，最后一下要用「这组不算」撤销整组。
      if (row.count + delta < 1) return;
      row.count += delta;
      row.correction += delta;
      if (row.unit === '秒') row.seconds = seconds(row.seconds + delta);
      else if (delta > 0) row.reps.push(manualRep(null));
      else row.reps.pop();
      return;
    }
    if (!this.live && delta > 0) this.begin(t);
    if (!this.live || this.count(hold) + delta < 0) return;
    this.live.offset += delta;
    if (!this.timed) {
      if (delta > 0) this.live.reps.push(manualRep(t));
      else this.live.reps.pop();
    }
  }

  discard() {
    if (this.rest) this.index = this.rows.pop().moveIndex;
    this.clear();
  }
}
