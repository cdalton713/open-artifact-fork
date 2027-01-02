import type { Menu, MenuItemConstructorOptions } from 'electron';
import type { Translate } from '../renderer/src/words.ts';
export type DesktopMenuItem = Omit<MenuItemConstructorOptions, 'submenu' | 'click'> & { submenu?: DesktopMenuItem[]; click?: () => void };
export interface MenuType {
  id: string;
  title?: string;
}
export type MenuRun = (name: string, arg?: unknown) => void;
export interface MenuOptions {
  t: Translate;
  types?: MenuType[];
  run: MenuRun;
  enabled?: (name: string) => boolean;
  appName?: string;
  platform?: NodeJS.Platform;
}
type Command = (name: string, label: string, extra?: { arg?: unknown; accelerator?: string; submenu?: DesktopMenuItem[] }) => DesktopMenuItem;
export interface MenuSnapshot {
  label: string;
  id?: string;
  role?: string;
  type: string;
  accelerator?: string;
  enabled: boolean;
  submenu?: MenuSnapshot[] | null;
}
/**
 * The menu bar. Every item that does something of the app's own is a named command (`commands.mjs`): the menu only
 * names it, so a test can run each one by name (test mode's `desktop.test.command`) and read the menu as it is
 * (`describeMenu`). What macOS itself provides (Services, Hide, Quit, Minimize, the window list) keeps its role.
 *
 * The words are the app's (`renderer/src/words.ts`, `menu.*`), in the language this run speaks; a type's name in
 * File ▸ New is the one the new-artifact dialog shows, in the dialog's two groups and order.
 *
 * File ▸ Add Site… opens the home page's dialog that adds a site (the page's command `add-site`), the dialog of
 * Settings → Sharing.
 *
 * `enabled(name)` says whether a command can run now (no artifact in front: Show in Finder, Move Files To…, Close Tab and
 * Reload are greyed out); the menu is built again when that changes (`menuKey`), and when the types change.
 */
import { BUILTIN_START, builtinStartOf } from '@openartifactsai/protocol';
import { typeName } from '../renderer/src/words.ts';

const order = (list: readonly string[]) => (a: MenuType, b: MenuType) => {
  const at = (id: string) => (list.includes(id) ? list.indexOf(id) : list.length);
  return at(a.id) - at(b.id);
};

/** The types under File ▸ New, as the new-artifact dialog groups them: those that start blank, then the agent's. */
export function newGroups(types: MenuType[]) {
  const list = Array.isArray(types) ? types.filter((type) => typeof type?.id === 'string') : [];
  return {
    blank: list.filter((type) => builtinStartOf(type.id) === 'blank').sort(order(BUILTIN_START.blank)),
    agent: list.filter((type) => builtinStartOf(type.id) !== 'blank').sort(order(BUILTIN_START.agent)),
  };
}

/**
 * The commands that act on the tab in front, which cannot run while the window's page covers it (a dialog, a panel,
 * the unsaved-work question): ⌘W would close a tab the person cannot see. Edit and zoom are not among them: they go
 * to the window's page then, where the dialog is.
 */
export function blockedWhileOverlay(name: string): boolean {
  return name === 'close-tab' || name === 'reload' || name === 'move';
}

/** A named command's item: `run(name, arg)` on click, `enabled(name)` now. */
const commandMaker =
  (run: MenuRun, enabled: (name: string) => boolean): Command =>
  (name, label, extra = {}) => ({
    id: name,
    label,
    enabled: enabled(name),
    click: () => run(name, extra.arg),
    ...(extra.accelerator ? { accelerator: extra.accelerator } : {}),
    ...(extra.submenu ? { submenu: extra.submenu } : {}),
  });
const sep: DesktopMenuItem = { type: 'separator' };

/**
 * A menu bar title with its access key, as Windows and Linux menus have them (Alt+F opens File): `&File`, or
 * `文件(&F)` for a word without the letter. macOS has none.
 */
export function accessKey(label: string, letter: string) {
  const at = /[a-z]/i.test(letter) ? label.toLowerCase().indexOf(letter.toLowerCase()) : -1;
  return at >= 0 ? `${label.slice(0, at)}&${label.slice(at)}` : `${label}(&${letter.toUpperCase()})`;
}

/** The menu bar titles of a platform: with access keys except on macOS. */
const titles = (platform: NodeJS.Platform) => (label: string, letter: string) => (platform === 'darwin' ? label : accessKey(label, letter));

/**
 * The Edit menu, the same in both windows: every item a command on the page in front. Redo is ⇧⌘Z on macOS, Ctrl+Y on
 * Windows (Ctrl+Shift+Z on Linux); Paste as plain text ⌥⇧⌘V on macOS, Ctrl+Shift+V elsewhere.
 */
const editMenu = (t: Translate, command: Command, platform: NodeJS.Platform) => ({
  label: titles(platform)(t('menu.edit'), 'E'),
  submenu: [
    command('edit:undo', t('menu.undo'), { accelerator: 'CmdOrCtrl+Z' }),
    command('edit:redo', t('menu.redo'), { accelerator: platform === 'win32' ? 'Ctrl+Y' : 'Shift+CmdOrCtrl+Z' }),
    sep,
    command('edit:cut', t('menu.cut'), { accelerator: 'CmdOrCtrl+X' }),
    command('edit:copy', t('menu.copy'), { accelerator: 'CmdOrCtrl+C' }),
    command('edit:paste', t('menu.paste'), { accelerator: 'CmdOrCtrl+V' }),
    command('edit:paste-plain', t('menu.pastePlain'), { accelerator: platform === 'darwin' ? 'Shift+Alt+CmdOrCtrl+V' : 'Ctrl+Shift+V' }),
    command('edit:delete', t('menu.delete')),
    command('edit:select-all', t('menu.selectAll'), { accelerator: 'CmdOrCtrl+A' }),
  ],
});

/** Quit as Windows names it in File (`E&xit`, `退出(&X)`), elsewhere the app's word. */
const quitItem = (t: Translate, appName: string, platform: NodeJS.Platform): DesktopMenuItem => ({
  role: 'quit' as const,
  label: platform === 'win32' ? accessKey(t('menu.quit', { app: appName }), 'x') : t('menu.quit', { app: appName }),
});

/**
 * The menu's template. `t`: the words; `types`: the library's types (`{ id, title }`); `run(name, arg)`: runs a
 * command; `enabled(name)`: whether it can run now; `appName`; `platform`.
 */
export function menuTemplate({
  t,
  types = [],
  run,
  enabled = () => true,
  appName = 'Open Artifacts',
  platform = process.platform,
}: MenuOptions): DesktopMenuItem[] {
  const command = commandMaker(run, enabled);
  const groups = newGroups(types);
  const typeItem = (type: MenuType) => command(`new:${type.id}`, typeName(t, type.id, type.title), { arg: type.id });
  const newMenu = [
    ...(groups.blank.length ? [{ label: t('group.blank'), enabled: false }, ...groups.blank.map(typeItem)] : []),
    ...(groups.blank.length && groups.agent.length ? [sep] : []),
    ...(groups.agent.length ? [{ label: t('group.agent'), enabled: false }, ...groups.agent.map(typeItem)] : []),
  ];
  const mac = platform === 'darwin';
  const title = titles(platform);
  if (!mac) {
    // Windows and Linux: no app menu. Settings and Agent plugins are in File, above Close Tab and Exit; About is the last
    // item of Help. App updates are macOS-only (`app-update.ts`), so is "Install as App…" (`installed-apps.ts`), so is
    // the Zoom of the Window menu. Tabs go by Ctrl+Tab and Ctrl+Shift+Tab, as in a browser.
    return [
      {
        label: title(t('menu.file'), 'F'),
        submenu: [
          { id: 'new', label: t('menu.new'), submenu: newMenu.length ? newMenu : [{ label: t('new.none'), enabled: false }] },
          command('new-dialog', t('menu.newDialog'), { accelerator: 'Ctrl+N' }),
          sep,
          command('open-folder', t('menu.openFolder'), { accelerator: 'Ctrl+O' }),
          command('import', t('menu.import'), { accelerator: 'Ctrl+Shift+O' }),
          command('import-link', t('menu.importLink')),
          sep,
          command('add-site', t('menu.addSite')),
          sep,
          command('reveal', t('menu.reveal'), { accelerator: 'Ctrl+Alt+R' }),
          command('move', t('menu.move')),
          sep,
          command('settings', t('menu.settings'), { accelerator: 'Ctrl+,' }),
          command('agents', t('menu.agents')),
          sep,
          command('close-tab', t('menu.closeTab'), { accelerator: 'Ctrl+W' }),
          sep,
          quitItem(t, appName, platform),
        ],
      },
      editMenu(t, command, platform),
      {
        label: title(t('menu.view'), 'V'),
        submenu: [
          command('reload', t('menu.reload'), { accelerator: 'Ctrl+R' }),
          command('toggle-sidebar', t('menu.toggleSidebar'), { accelerator: 'Ctrl+Shift+S' }),
          sep,
          command('zoom-reset', t('menu.actualSize'), { accelerator: 'Ctrl+0' }),
          command('zoom-in', t('menu.zoomIn'), { accelerator: 'Ctrl+=' }),
          command('zoom-out', t('menu.zoomOut'), { accelerator: 'Ctrl+-' }),
          sep,
          command('fullscreen', t('menu.fullscreen'), { accelerator: 'F11' }),
        ],
      },
      {
        label: title(t('menu.window'), 'W'),
        submenu: [
          { role: 'minimize' as const, label: t('menu.minimize') },
          sep,
          command('previous-tab', t('menu.previousTab'), { accelerator: 'Ctrl+Shift+Tab' }),
          command('next-tab', t('menu.nextTab'), { accelerator: 'Ctrl+Tab' }),
        ],
      },
      {
        label: title(t('menu.help'), 'H'),
        submenu: [command('logs', t('menu.logs')), command('doctor', t('menu.doctor')), sep, command('about', t('menu.about', { app: appName }))],
      },
    ];
  }
  return [
    {
      label: appName,
      submenu: [
        command('about', t('menu.about', { app: appName })),
        command('check-updates', t('appUpdate.check')),
        sep,
        command('settings', t('menu.settings'), { accelerator: 'CmdOrCtrl+,' }),
        command('agents', t('menu.agents')),
        sep,
        { role: 'services' as const, label: t('menu.services') },
        sep,
        { role: 'hide' as const, label: t('menu.hide', { app: appName }) },
        { role: 'hideOthers' as const, label: t('menu.hideOthers') },
        { role: 'unhide' as const, label: t('menu.showAll') },
        sep,
        quitItem(t, appName, platform),
      ],
    },
    {
      label: t('menu.file'),
      submenu: [
        { id: 'new', label: t('menu.new'), submenu: newMenu.length ? newMenu : [{ label: t('new.none'), enabled: false }] },
        command('new-dialog', t('menu.newDialog'), { accelerator: 'CmdOrCtrl+N' }),
        sep,
        command('open-folder', t('menu.openFolder'), { accelerator: 'CmdOrCtrl+O' }),
        command('import', t('menu.import'), { accelerator: 'CmdOrCtrl+Shift+O' }),
        command('import-link', t('menu.importLink')),
        sep,
        command('add-site', t('menu.addSite')),
        sep,
        command('reveal', t('menu.reveal'), { accelerator: 'CmdOrCtrl+Alt+R' }),
        command('move', t('menu.move')),
        command('install-app', t('menu.installApp')),
        sep,
        command('close-tab', t('menu.closeTab'), { accelerator: 'CmdOrCtrl+W' }),
      ],
    },
    editMenu(t, command, platform),
    {
      label: t('menu.view'),
      submenu: [
        command('reload', t('menu.reload'), { accelerator: 'CmdOrCtrl+R' }),
        command('toggle-sidebar', t('menu.toggleSidebar'), { accelerator: 'Ctrl+Cmd+S' }),
        sep,
        command('zoom-reset', t('menu.actualSize'), { accelerator: 'CmdOrCtrl+0' }),
        command('zoom-in', t('menu.zoomIn'), { accelerator: 'CmdOrCtrl+=' }),
        command('zoom-out', t('menu.zoomOut'), { accelerator: 'CmdOrCtrl+-' }),
        sep,
        command('fullscreen', t('menu.fullscreen'), { accelerator: 'Ctrl+Cmd+F' }),
      ],
    },
    {
      label: t('menu.window'),
      role: 'windowMenu' as const,
      submenu: [
        { role: 'minimize' as const, label: t('menu.minimize') },
        { role: 'zoom' as const, label: t('menu.zoom') },
        sep,
        command('previous-tab', t('menu.previousTab'), { accelerator: 'CmdOrCtrl+Shift+[' }),
        command('next-tab', t('menu.nextTab'), { accelerator: 'CmdOrCtrl+Shift+]' }),
        sep,
        { role: 'front' as const, label: t('menu.front') },
      ],
    },
    {
      label: t('menu.help'),
      role: 'help' as const,
      submenu: [command('logs', t('menu.logs')), command('doctor', t('menu.doctor'))],
    },
  ];
}

/**
 * The menu bar of an artifact installed as an app (`artifact-app.ts`): the app menu (About, the library in the desktop
 * app, Hide, Quit), File (Show Artifact Folder in Finder, Close Window), Edit, View (Reload, zoom, full screen) and
 * Window. `appName`: the app's name (the artifact's); macOS itself shows the package's `CFBundleName` ("Open
 * Artifact") as the bold name of the first menu, whatever its label here.
 */
export function artifactMenuTemplate({
  t,
  run,
  enabled = () => true,
  appName,
  platform = process.platform,
}: Omit<MenuOptions, 'types'> & { appName: string }): DesktopMenuItem[] {
  const command = commandMaker(run, enabled);
  const mac = platform === 'darwin';
  const title = titles(platform);
  return [
    ...(mac
      ? [
          {
            label: appName,
            submenu: [
              command('about', t('menu.about', { app: appName })),
              sep,
              command('library', t('menu.openLibrary')),
              sep,
              { role: 'services' as const, label: t('menu.services') },
              sep,
              { role: 'hide' as const, label: t('menu.hide', { app: appName }) },
              { role: 'hideOthers' as const, label: t('menu.hideOthers') },
              { role: 'unhide' as const, label: t('menu.showAll') },
              sep,
              quitItem(t, appName, platform),
            ],
          },
        ]
      : []),
    {
      label: title(t('menu.file'), 'F'),
      submenu: [
        command('reveal', t('menu.reveal'), { accelerator: 'CmdOrCtrl+Alt+R' }),
        sep,
        command('close-window', t('menu.closeWindow'), { accelerator: 'CmdOrCtrl+W' }),
        ...(mac ? [] : [sep, quitItem(t, appName, platform)]),
      ],
    },
    editMenu(t, command, platform),
    {
      label: title(t('menu.view'), 'V'),
      submenu: [
        command('reload', t('menu.reload'), { accelerator: 'CmdOrCtrl+R' }),
        sep,
        command('zoom-reset', t('menu.actualSize'), { accelerator: 'CmdOrCtrl+0' }),
        command('zoom-in', t('menu.zoomIn'), { accelerator: 'CmdOrCtrl+=' }),
        command('zoom-out', t('menu.zoomOut'), { accelerator: 'CmdOrCtrl+-' }),
        sep,
        command('fullscreen', t('menu.fullscreen'), { accelerator: mac ? 'Ctrl+Cmd+F' : 'F11' }),
      ],
    },
    mac
      ? {
          label: t('menu.window'),
          role: 'windowMenu' as const,
          submenu: [
            { role: 'minimize' as const, label: t('menu.minimize') },
            { role: 'zoom' as const, label: t('menu.zoom') },
            sep,
            { role: 'front' as const, label: t('menu.front') },
          ],
        }
      : { label: title(t('menu.window'), 'W'), submenu: [{ role: 'minimize' as const, label: t('menu.minimize') }] },
  ];
}

/** The commands a template names (every item with a click), for a check that each has a handler. */
export function templateCommands(template: DesktopMenuItem[]) {
  const out: string[] = [];
  const walk = (items: DesktopMenuItem[]) => {
    for (const item of items ?? []) {
      if (item.click && item.id) out.push(item.id);
      if (Array.isArray(item.submenu)) walk(item.submenu);
    }
  };
  walk(template);
  return out;
}

/** A built `Menu` as plain data (what a test reads): label, id, role, type, accelerator, enabled, submenu. */
export function describeMenu(menu: Menu | null): MenuSnapshot[] | null {
  if (!menu) return null;
  return menu.items.map((item) => ({
    label: item.label,
    ...(item.id ? { id: item.id } : {}),
    ...(item.role ? { role: item.role } : {}),
    type: item.type,
    ...(item.accelerator ? { accelerator: String(item.accelerator) } : {}),
    enabled: item.enabled,
    ...(item.submenu ? { submenu: describeMenu(item.submenu) } : {}),
  }));
}
