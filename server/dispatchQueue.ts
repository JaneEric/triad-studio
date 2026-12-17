// Only serialize launch. A direct CLI releases its slot at spawn, a background
// dispatcher when it returns the job id. Failure before either must also release.
export class DispatchQueue {
  private waiting: { priority: "normal" | "high"; start: () => void }[] = [];
  private busy = false;

  submit<T>(priority: "normal" | "high", launch: (started: () => void) => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      const start = async () => {
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          this.busy = false;
          this.next();
        };
        try { resolve(await launch(release)); }
        catch (error) { reject(error); }
        finally { release(); }
      };
      this.waiting.push({ priority, start });
      this.next();
    });
  }

  private next() {
    if (this.busy || !this.waiting.length) return;
    this.busy = true;
    const firstHigh = this.waiting.findIndex(item => item.priority === "high");
    const [job] = this.waiting.splice(Math.max(0, firstHigh), 1);
    job.start();
  }
}
