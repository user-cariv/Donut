// Donut Blocker - fingerprint protection (runs in the page's own context).
// Adds tiny random noise to canvas and audio reads and hides exact hardware details.
(() => {
  try {
    const seed = Math.floor(Math.random() * 255) + 1;

    const noise = (data) => {
      for (let i = 0; i < data.length; i += 4 * 97) data[i] = data[i] ^ (seed & 1);
    };

    const origGet = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...a) {
      const d = origGet.apply(this, a);
      try { noise(d.data); } catch (e) {}
      return d;
    };

    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...a) {
      try {
        const w = this.width, h = this.height;
        if (w && h && w * h < 4000000 && this.getContext("2d")) {
          const c = document.createElement("canvas");
          c.width = w; c.height = h;
          const x = c.getContext("2d");
          x.drawImage(this, 0, 0);
          const id = origGet.call(x, 0, 0, w, h);
          noise(id.data);
          x.putImageData(id, 0, 0);
          return origToDataURL.apply(c, a);
        }
      } catch (e) {}
      return origToDataURL.apply(this, a);
    };

    if (window.AudioBuffer) {
      const og = AudioBuffer.prototype.getChannelData;
      const done = new WeakSet();
      AudioBuffer.prototype.getChannelData = function (ch) {
        const d = og.call(this, ch);
        if (!done.has(d)) {
          done.add(d);
          for (let i = 0; i < d.length; i += 100) d[i] += 1e-7 * (seed / 255);
        }
        return d;
      };
    }

    Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 4, configurable: true });
    Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => 8, configurable: true });
  } catch (e) {}
})();
