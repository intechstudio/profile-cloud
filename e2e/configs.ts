// Config files as a test writes them into the folder: the fields the editor
// writes today, with an encoder preset as the payload. Made up, no user data.

import { randomUUID } from "node:crypto";

export function presetFile(
  fields: { id?: string; name: string; comment?: string } & Record<
    string,
    unknown
  >,
) {
  const { comment = fields.name, ...rest } = fields;
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    description: "",
    type: "encoder",
    configType: "preset",
    configs: {
      events: [
        { event: 0, config: "--[[@cb]] --[[Encoder Init]]" },
        { event: 2, config: `--[[@c]] --[[${comment}]]` },
      ],
    },
    version: { major: "1", minor: "8", patch: "1" },
    virtualPath: "",
    createdAt: now,
    modifiedAt: now,
    ...rest,
  };
}
