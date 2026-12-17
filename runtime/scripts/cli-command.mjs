// Resolve npm .cmd launchers without sending user prompts through cmd.exe.
export const cliCommand = process.platform === "win32"
  ? (await import("../../dist-server/adapters/discover.js")).cliCommand
  : (bin, args) => [bin, args];
