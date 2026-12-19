const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Data, NtExecutable, NtExecutableResource, Resource } = require("resedit");

const filename = process.argv[2];
const executable = NtExecutable.from(readFileSync(filename), { ignoreCert: true });
const resources = NtExecutableResource.from(executable);
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
const icon = Data.IconFile.from(readFileSync(join(__dirname, "ravible-icon.ico")));

for (const { id, lang } of groups.length ? groups : [{ id: 1, lang: 1033 }]) {
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries, id, lang, icon.icons.map(item => item.data),
  );
}
resources.outputResource(executable);
writeFileSync(filename, Buffer.from(executable.generate()));
