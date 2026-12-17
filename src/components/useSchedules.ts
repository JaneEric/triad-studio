import { useCallback, useEffect, useRef, useState } from "react";
import type { Schedule } from "../types";

// A schedule exists before its first conversation. Keep the definitions
// separate from the ledger so a saved task is immediately available to edit.
export function useSchedules() {
  const [tasks, setTasks] = useState<Schedule[]>([]);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (document.hidden || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch("/api/schedules", { signal:controller.signal });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.schedules)) throw new Error();
      if (!controller.signal.aborted) {
        setTasks(data.schedules);
        setFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, []);

  const running = tasks.some(task => task.status === "running");
  useEffect(() => {
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, running ? 2500 : 15000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [refresh, running]);

  function update(id: string, task?: Schedule) {
    request.current?.abort();
    request.current = null;
    setTasks(previous => {
      if (!task) return previous.filter(item => item.id !== id);
      return previous.some(item => item.id === id)
        ? previous.map(item => item.id === id ? task : item) : [task, ...previous];
    });
    setFailed(false);
  }
  return { tasks, update, failed, refresh };
}
