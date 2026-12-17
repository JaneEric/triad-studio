import type { StreamBlock } from "../../../server/types";
import { t } from "../../i18n";

export type Activity = Extract<StreamBlock, { type: "command" | "commentary" | "diff_group" }>;
export type ActivityGroup = Pick<StreamBlock, "id" | "ts" | "worker" | "cliId"> & {
  type: "activity_group";
  agent: "gemini" | "claude" | "codex";
  items: Activity[];
  live: boolean;
};

function isActivity(block: StreamBlock): block is Activity {
  return block.type === "command" || block.type === "diff_group" ||
    (block.type === "commentary" && !(block.live && !block.text));
}

// Legacy job logs have no agent field on commands and diffs.
const speaker = (block: StreamBlock) => ("agent" in block && block.agent) || "codex";
const source = (block: StreamBlock) => [speaker(block), block.cliId, block.worker].join("/");

export function groupStreamBlocks(blocks: readonly StreamBlock[], running: boolean): (StreamBlock | ActivityGroup)[] {
  const result: (StreamBlock | ActivityGroup)[] = [];
  const latest = new Map<string, ActivityGroup>();
  for (let i = 0; i < blocks.length;) {
    const first = blocks[i++];
    const key = source(first);
    if (!isActivity(first)) {
      // Parallel workers can emit their live markers together, after both
      // logs. Match each marker to its own most recent group in this turn.
      if (first.type === "user_message" || first.type === "brief") latest.clear();
      else {
        const group = latest.get(key);
        if (running && group && "live" in first && first.live) group.live = true;
        latest.delete(key);
      }
      result.push(first);
      continue;
    }
    const items = [first];
    while (i < blocks.length) {
      const next = blocks[i];
      if (!isActivity(next) || key !== source(next)) break;
      items.push(next);
      i++;
    }
    const group: ActivityGroup = { type: "activity_group", id: first.id, ts: first.ts, agent: speaker(first),
      cliId: first.cliId, worker: first.worker, items, live: running && i === blocks.length };
    latest.set(key, group);
    result.push(group);
  }
  return result;
}

export const failedCommand = (item: Activity) => item.type === "command" && item.exitCode !== 0;
export const toolCall = (item: Activity) => item.type === "commentary" && item.title === "工具调用";

export function activitySummary({items, live}: ActivityGroup) {
  const paths = new Set<string>();
  let commands = 0, failures = 0, thoughts = 0, tools = 0;
  for (const item of items) {
    if (item.type === "command") {
      commands++;
      if (failedCommand(item)) failures++;
    } else if (item.type === "diff_group") {
      for (const file of item.files) paths.add(file.path);
    } else if (toolCall(item)) tools++;
    else thoughts++;
  }
  return [
    commands && t("已运行 {n} 条命令", { n: commands }),
    failures && t("{n} 条失败", { n: failures }),
    paths.size && t("修改 {n} 个文件", { n: paths.size }),
    tools && t("{n} 次工具调用", { n: tools }),
    thoughts && t("{n} 条思考", { n: thoughts }),
    !live && commands === items.length && !failures && t("全部成功")
  ].filter(Boolean).join(" · ");
}
