// The card index for browsers without WebGL: a bar for each section, as high as it is similar to the question.
export class FlatIndex {
  constructor(canvas, place) {
    this.canvas = canvas;
    this.place = place;
    this.still = true;
    this.bars = [];
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  fill(documents) {
    this.rows = documents.map(({ sections }) => sections.length);
    this.bars = [];
    this.draw();
  }

  search() {}

  point() {}

  touch(index) {
    if (index === this.touched) return;
    this.touched = index;
    this.draw();
  }

  take() {}

  async putBack() {}

  letGo() {}

  async ask(scores, best, { landed }) {
    const top = Math.max(...scores, 0.001);
    this.bars = scores.map((score, index) => ({ height: Math.max(0.02, score / top), best: best.includes(index) }));
    this.draw();
    best.forEach((_, place) => landed(place));
  }

  arrange() {
    const view = this.canvas.getBoundingClientRect();
    const room = this.place.getBoundingClientRect();
    const tall = (room.height * 0.96) / this.rows.length;
    const left = room.left - view.left + room.width * 0.06;
    const wide = room.width * 0.9;
    let index = 0;
    return this.rows.flatMap((many, row) => Array.from({ length: many }, (_, number) => ({
      index: index++,
      x: left + (number * wide) / many,
      room: wide / many,
      width: Math.max(1, Math.min(14, (wide / many) * 0.75)),
      bottom: room.top - view.top + (row + 1) * tall,
      tall: tall * 0.85,
    })));
  }

  draw() {
    const { canvas } = this;
    if (!this.rows || !canvas.clientWidth) return;
    const dense = Math.min(devicePixelRatio, 2);
    canvas.width = canvas.clientWidth * dense;
    canvas.height = canvas.clientHeight * dense;
    const context = canvas.getContext("2d");
    context.scale(dense, dense);
    for (const { index, x, width, bottom, tall } of this.arrange()) {
      const { height, best } = this.bars[index] ?? { height: 0.02 };
      context.fillStyle = index === this.touched ? "#fff" : best ? "#ffd43b" : "#8ea3bd";
      context.fillRect(x, bottom - tall * height, width, tall * height);
    }
  }

  at(x, y) {
    const view = this.canvas.getBoundingClientRect();
    const bar = this.arrange().find((one) => x - view.left >= one.x && x - view.left < one.x + one.room
      && y - view.top <= one.bottom && y - view.top >= one.bottom - one.tall);
    return bar ? bar.index : null;
  }
}
