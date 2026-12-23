import { beforeEach, describe, expect, it } from "vitest";

import { createProject, resetDatabase } from "@/test/db";
import { environmentsFile, readEnvironmentsFile } from "@/utils/environment-file";

import {
  createRunEnvironment,
  exportRunEnvironments,
  importRunEnvironments,
  listRunEnvironments,
  resolveEnvironmentForRunner,
  setDefaultRunEnvironment,
} from "./run-environment.service";

beforeEach(resetDatabase);

describe("importRunEnvironments", () => {
  async function exported() {
    const { project } = await createProject("Source");
    await createRunEnvironment(project.id, { name: "SIT", webBaseUrl: "https://sit.example.com", variables: [] });
    const pro = await createRunEnvironment(project.id, {
      name: "PRO",
      webBaseUrl: "https://example.com",
      startPath: "/sign-in",
      variables: [
        { key: "USER_EMAIL", value: "qa@example.com", secret: false, group: null },
        { key: "USER_PASS", value: "hunter2", secret: true, group: "WEB" },
      ],
    });
    await setDefaultRunEnvironment(pro.id);
    const text = JSON.stringify(environmentsFile(await listRunEnvironments(project.id)));
    return { project, text, file: readEnvironmentsFile(text) };
  }

  it("creates a project's environments again, default included, secrets blank", async () => {
    const { text, file } = await exported();
    expect(text).not.toContain("hunter2");
    const { project } = await createProject("Target");

    expect(await importRunEnvironments(project.id, file)).toEqual({
      added: ["PRO", "SIT"],
      skipped: [],
      blankSecrets: [{ environment: "PRO", key: "USER_PASS" }],
    });
    const [pro, sit] = await listRunEnvironments(project.id);
    expect(pro).toMatchObject({
      name: "PRO",
      isDefault: true,
      webBaseUrl: "https://example.com",
      startPath: "/sign-in",
      variables: [
        { key: "USER_EMAIL", value: "qa@example.com", secret: false },
        { key: "USER_PASS", value: null, secret: true, group: "WEB", empty: true },
      ],
    });
    expect(sit).toMatchObject({ name: "SIT", isDefault: false });
  });

  it("restores secret values with the export's password, and refuses a wrong one", async () => {
    const { project: source } = await exported();
    const text = JSON.stringify(await exportRunEnvironments(source.id, "correct horse"));
    expect(text).not.toContain("hunter2");
    const file = readEnvironmentsFile(text);
    const { project } = await createProject("Target");

    await expect(importRunEnvironments(project.id, { ...file, password: "wrong horse" })).rejects.toThrow("Wrong password");
    expect(await listRunEnvironments(project.id)).toEqual([]);

    expect(await importRunEnvironments(project.id, { ...file, password: "correct horse" })).toMatchObject({
      added: ["PRO", "SIT"],
      blankSecrets: [],
    });
    const [pro] = await listRunEnvironments(project.id);
    expect(pro!.variables[1]).toMatchObject({ key: "USER_PASS", value: null, secret: true, empty: false });
    expect((await resolveEnvironmentForRunner(pro!.id))!.vars.USER_PASS).toBe("hunter2");
  });

  it("leaves an environment of the same name, and the default, as they are", async () => {
    const { file } = await exported();
    const { project } = await createProject("Target");
    await createRunEnvironment(project.id, { name: "SIT", webBaseUrl: "https://mine.example.com", variables: [] });

    expect(await importRunEnvironments(project.id, file)).toMatchObject({ added: ["PRO"], skipped: ["SIT"] });
    expect((await listRunEnvironments(project.id))[0]).toMatchObject({
      name: "SIT",
      isDefault: true,
      webBaseUrl: "https://mine.example.com",
    });
  });
});
