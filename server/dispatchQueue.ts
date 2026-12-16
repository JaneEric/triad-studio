// Serialize only the short structured launch handshake, never the background
// execution. Pending requests at the same priority remain FIFO.
export class DispatchQueue {
  private waiting: { high: boolean; run: () => Promise<void> }[] = [];
  private busy = false;

  submit<T>(priority: "normal" | "high", launch: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({ high: priority === "high", run: async () => {
        try { resolve(await launch()); }
        catch (error) { reject(error); }
      } });
      void this.drain();
    });
  }

  private async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.waiting.length) {
        const index = this.waiting.findIndex(item => item.high);
        const [next] = this.waiting.splice(Math.max(0, index), 1);
        await next.run();
      }
    } finally { this.busy = false; }
  }
}
