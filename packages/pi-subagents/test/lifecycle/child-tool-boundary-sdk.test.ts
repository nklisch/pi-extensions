import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "@sinclair/typebox";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionAPI, type ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { createSubagentSession } from "#src/lifecycle/create-subagent-session";
import { createSubagentSessionDeps, createSubagentSessionIO } from "#test/helpers/subagent-session-io";
import { STUB_SNAPSHOT } from "#test/helpers/stub-ctx";

it("keeps wake-dependent tools excluded through real SDK registration refreshes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-child-tool-boundary-"));
  let child: Awaited<ReturnType<typeof createSubagentSession>> | undefined;
  try {
    const settingsManager = SettingsManager.inMemory();
    const modelRuntime = await ModelRuntime.create({
      authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"),
      modelsStorePath: join(dir, "models-store.json"),
    });
    let extension!: ExtensionAPI;
    const register = (name: string) => extension.registerTool({
      name, label: name, description: name, parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
    });
    const io = createSubagentSessionIO();
    io.getAgentDir.mockReturnValue(dir);
    io.createResourceLoader.mockImplementation((options) => new DefaultResourceLoader({
      ...options, settingsManager, noExtensions: true, noSkills: true,
      extensionFactories: [(pi) => {
        extension = pi;
        register("background");
        pi.on("session_start", () => { register("monitor"); register("jobs"); register("ordinary_tool"); });
      }],
    }) as ReturnType<typeof io.createResourceLoader>);
    io.createSession.mockImplementation((options) => createAgentSession({
      ...options, resourceLoader: options.resourceLoader as ResourceLoader,
      modelRuntime, settingsManager, sessionManager: SessionManager.inMemory(dir),
    }));
    child = await createSubagentSession(
      { snapshot: { ...STUB_SNAPSHOT, cwd: dir }, type: "Explore" },
      createSubagentSessionDeps({ io }),
    );
    const session = child.session;
    expect(session.getActiveToolNames()).toContain("ordinary_tool");
    expect(session.getActiveToolNames()).toContain("read");
    for (const name of ["background", "monitor", "jobs"]) {
      expect(session.getActiveToolNames()).not.toContain(name);
    }
    // Re-registration and unrelated late registrations rebuild Pi's tool set.
    register("background");
    register("late_tool");
    extension.setActiveTools([...extension.getActiveTools(), "background", "monitor", "jobs", "late_tool"]);
    expect(session.getActiveToolNames()).toContain("late_tool");
    for (const name of ["background", "monitor", "jobs"]) {
      expect(session.getActiveToolNames()).not.toContain(name);
      expect(session.agent.state.tools.map((tool) => tool.name)).not.toContain(name);
    }
  } finally {
    await child?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
