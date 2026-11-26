import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

const PROFILE_BASENAME = Object.freeze({
  data: "data",
  ardenDb: "arden.db"
});

export const EPHEMERAL_PREFIX = "arden-ephemeral-dev-";

export function assertFreshThrowawayProfile(dataDir) {
  const data = resolve(dataDir);
  const root = dirname(data);
  const refuse = (why) => {
    throw new Error(`Refusing to seed ${data}: ${why}`);
  };
  if (basename(data) !== PROFILE_BASENAME.data) refuse("not the data folder of a profile");
  if (!basename(root).startsWith(EPHEMERAL_PREFIX)) refuse("not an ephemeral dev profile");
  if (!existsSync(root)) refuse("its profile folder does not exist");
  if (realpathSync(dirname(root)) !== realpathSync(tmpdir())) refuse("not under the temp folder");
  if (!existsSync(join(root, "owner.pid"))) refuse("no owner.pid: not made by dev.mjs --ephemeral");
  if (existsSync(data) && readdirSync(data).length > 0) refuse("it already holds data");
}

export function assertThrowawayDatabase(databasePath) {
  const target = resolve(databasePath);
  const data = dirname(target);
  const root = dirname(data);
  const refuse = (why) => {
    throw new Error(`Refusing to write ${target}: ${why}`);
  };
  if (basename(target) !== PROFILE_BASENAME.ardenDb) refuse("not the profile database");
  if (basename(data) !== PROFILE_BASENAME.data || !basename(root).startsWith(EPHEMERAL_PREFIX))
    refuse("not inside an ephemeral dev profile");
  if (!existsSync(join(root, "owner.pid"))) refuse("no owner.pid");
  for (const folder of [root, data]) {
    if (existsSync(folder) && lstatSync(folder).isSymbolicLink()) refuse(`${folder} is a link`);
  }
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) refuse("the database is a link");
  const temp = realpathSync(tmpdir());
  const realRoot = realpathSync(root);
  if (dirname(realRoot) !== temp) refuse("its real location is not directly under the temp folder");
  if (existsSync(data) && !realpathSync(data).startsWith(realRoot + sep))
    refuse("the data folder resolves outside the profile");
}
