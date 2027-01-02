/**
 * What the rooms told the site hub about themselves (`hub.ts`), kept in the hub's SQLite:
 *
 * - whose computer a room asked about (`GET /presence?user=&room=`): it is told when that person's answer flips;
 * - that a room has pages open whose roles a plugin decides (`POST /rooms/awake`);
 * - which published type's artifact a room runs (`POST /types/watch`);
 * - which design systems a room syncs a copy of automatically (`POST /systems/follow`): it is told when one changes.
 *
 * A room says each of these once, not on every page, and the hub hibernates whenever nothing happens: kept in memory
 * only, a role a plugin takes back would not reach the pages open since before. So each room has a row, written only
 * when something about it changes; an instance reads the rows once, at its first use, and answers from memory.
 */

/** The hub's table of these, one row per room. */
export const HUB_ROOMS_TABLE = 'oa_hub_rooms';
/** The hub's table of the systems rooms follow, one row per room and system. */
export const HUB_FOLLOWS_TABLE = 'oa_hub_follows';
/** Most rooms kept; past it the oldest goes. */
export const MAX_HUB_ROOMS = 100_000;
/** Most systems one room follows (a design installs a few). */
const MAX_FOLLOWED = 32;

/** The hub's SQLite, as far as this uses it. */
export interface HubSql {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): { toArray(): T[] };
}

interface RoomRow {
  /** Whose computer it asked about. */
  user: string | null;
  /** The published type it runs. */
  type: string | null;
  /** When it said it has pages whose roles a plugin decides, ms (null: it did not). */
  awake: number | null;
}

export class HubRooms {
  readonly #sql: HubSql | null;
  #rows: Map<string, RoomRow> | null = null;
  readonly #byUser = new Map<string, Set<string>>();
  readonly #byType = new Map<string, Set<string>>();
  /** room → the systems it follows. */
  #follows: Map<string, Set<string>> | null = null;
  readonly #bySystem = new Map<string, Set<string>>();

  /** `sql` null (tests): in memory only. */
  constructor(sql: HubSql | null) {
    this.#sql = sql;
  }

  #all(): Map<string, RoomRow> {
    if (this.#rows) return this.#rows;
    const rows = (this.#rows = new Map<string, RoomRow>());
    if (!this.#sql) return rows;
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS ${HUB_ROOMS_TABLE} (room TEXT PRIMARY KEY, user TEXT, type TEXT, awake INTEGER) WITHOUT ROWID`);
    for (const { room, user, type, awake } of this.#sql.exec<{ room: string } & RoomRow>(`SELECT room, user, type, awake FROM ${HUB_ROOMS_TABLE}`).toArray()) {
      rows.set(room, { user, type, awake: awake === null ? null : Number(awake) });
      if (user !== null) add(this.#byUser, user, room);
      if (type !== null) add(this.#byType, type, room);
    }
    return rows;
  }

  #change(room: string, patch: Partial<RoomRow>): void {
    const rows = this.#all();
    const before = rows.get(room) ?? { user: null, type: null, awake: null };
    const row = { ...before, ...patch };
    if (row.user !== before.user) {
      if (before.user !== null) remove(this.#byUser, before.user, room);
      if (row.user !== null) add(this.#byUser, row.user, room);
    }
    if (row.type !== before.type) {
      if (before.type !== null) remove(this.#byType, before.type, room);
      if (row.type !== null) add(this.#byType, row.type, room);
    }
    if (row.user === null && row.type === null && row.awake === null) {
      if (rows.delete(room)) this.#sql?.exec(`DELETE FROM ${HUB_ROOMS_TABLE} WHERE room = ?`, room);
      return;
    }
    rows.set(room, row);
    this.#sql?.exec(
      `INSERT INTO ${HUB_ROOMS_TABLE} (room, user, type, awake) VALUES (?, ?, ?, ?) ON CONFLICT (room) DO UPDATE SET user = excluded.user, type = excluded.type, awake = excluded.awake`,
      room,
      row.user,
      row.type,
      row.awake,
    );
    if (rows.size > MAX_HUB_ROOMS) this.forget(rows.keys().next().value!);
  }

  /** Room `room` asks about `user`'s computer. */
  watchUser(room: string, user: string): void {
    if (this.#all().get(room)?.user !== user) this.#change(room, { user });
  }

  /** Room `room` runs an artifact of the published type `type`. */
  watchType(room: string, type: string): void {
    if (this.#all().get(room)?.type !== type) this.#change(room, { type });
  }

  #allFollows(): Map<string, Set<string>> {
    if (this.#follows) return this.#follows;
    const follows = (this.#follows = new Map<string, Set<string>>());
    if (!this.#sql) return follows;
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS ${HUB_FOLLOWS_TABLE} (room TEXT, system TEXT, PRIMARY KEY (room, system)) WITHOUT ROWID`);
    for (const { room, system } of this.#sql.exec<{ room: string; system: string }>(`SELECT room, system FROM ${HUB_FOLLOWS_TABLE}`).toArray()) {
      add(follows, room, system);
      add(this.#bySystem, system, room);
    }
    return follows;
  }

  /** Room `room` follows these design systems, and no other. */
  follow(room: string, systems: readonly string[]): void {
    const follows = this.#allFollows();
    const before = follows.get(room) ?? new Set<string>();
    const next = new Set(systems.slice(0, MAX_FOLLOWED));
    for (const system of [...before]) {
      if (next.has(system)) continue;
      remove(follows, room, system);
      remove(this.#bySystem, system, room);
      this.#sql?.exec(`DELETE FROM ${HUB_FOLLOWS_TABLE} WHERE room = ? AND system = ?`, room, system);
    }
    for (const system of next) {
      if (before.has(system)) continue;
      add(follows, room, system);
      add(this.#bySystem, system, room);
      this.#sql?.exec(`INSERT OR IGNORE INTO ${HUB_FOLLOWS_TABLE} (room, system) VALUES (?, ?)`, room, system);
    }
    if (follows.size > MAX_HUB_ROOMS) this.follow(follows.keys().next().value!, []);
  }

  /** The rooms that follow design system `system`. */
  ofSystem(system: string): string[] {
    this.#allFollows();
    return [...(this.#bySystem.get(system) ?? [])];
  }

  /** Room `room` said, at `at` (ms), that it has pages whose roles a plugin decides. */
  awake(room: string, at: number): void {
    if (this.#all().get(room)?.awake !== at) this.#change(room, { awake: at });
  }

  /** Room `room`'s artifact closed. */
  forget(room: string): void {
    if (this.#all().has(room)) this.#change(room, { user: null, type: null, awake: null });
    if (this.#allFollows().has(room)) this.follow(room, []);
  }

  /** Room `room` had no page as of `at`: asked no more for roles or presence, unless it said it was awake since. */
  empty(room: string, at: number): void {
    const row = this.#all().get(room);
    if (!row || (row.awake !== null && row.awake >= at)) return;
    this.#change(room, { user: null, awake: null });
  }

  /** The rooms that asked about `user`. */
  ofUser(user: string): string[] {
    this.#all();
    return [...(this.#byUser.get(user) ?? [])];
  }

  /** The rooms running an artifact of `type`. */
  ofType(type: string): string[] {
    this.#all();
    return [...(this.#byType.get(type) ?? [])];
  }

  /** The rooms whose pages' roles a change of every role may move: the awake ones, and those that asked about someone. */
  open(): string[] {
    return [...this.#all()].filter(([, row]) => row.awake !== null || row.user !== null).map(([room]) => room);
  }

  /** How many rooms there are of each. */
  counts(): { watching: number; awake: number; types: number } {
    const out = { watching: 0, awake: 0, types: 0 };
    for (const row of this.#all().values()) {
      if (row.user !== null) out.watching++;
      if (row.awake !== null) out.awake++;
      if (row.type !== null) out.types++;
    }
    return out;
  }
}

function add(map: Map<string, Set<string>>, key: string, room: string): void {
  const rooms = map.get(key);
  if (rooms) rooms.add(room);
  else map.set(key, new Set([room]));
}

function remove(map: Map<string, Set<string>>, key: string, room: string): void {
  const rooms = map.get(key);
  if (rooms?.delete(room) && rooms.size === 0) map.delete(key);
}
