/**
 * What a package adds to its `Info.plist` (`@electron/packager`'s `extendInfo`).
 *
 * Always: what macOS shows when it asks whether the app may use the camera, the microphone or this computer's location,
 * for a page the person allowed them (`src/devices.ts`). A release also needs the matching entitlements
 * (`build/entitlements.mac.plist`), or the hardened runtime refuses them without asking.
 *
 * Nothing else by default: a package declares no URL scheme, so installing or running it never makes it the handler of
 * `open-artifacts://`. With `OA_DESKTOP_URL_SCHEME=1` set when packaging, it declares the scheme
 * (`CFBundleURLTypes`), and the one of before the rename beside it (`open-artifact://`, `legacy.ts`: links written
 * down then still open): macOS then hands such links to it through `open-url` once the app has been run from where it
 * is installed. Nothing here registers anything; that is the system's, on its own terms.
 *
 * Pure functions: the unit tests check what is generated without building a package.
 */
import { SCHEMES } from '../src/links.ts';

/** Whether the environment asks for the scheme to be declared (exactly `OA_DESKTOP_URL_SCHEME=1`). */
export const urlSchemeFromEnv = (env = process.env) => env.OA_DESKTOP_URL_SCHEME === '1';

const LOCATION = 'A page of an artifact learns where this computer is, once you allow it.';
export const USAGE_DESCRIPTIONS = {
  NSCameraUsageDescription: 'A page of an artifact uses the camera, once you allow it.',
  NSMicrophoneUsageDescription: 'A page of an artifact uses the microphone, once you allow it.',
  NSLocationUsageDescription: LOCATION,
  NSLocationWhenInUseUsageDescription: LOCATION,
};

/** The keys added to `Info.plist`: the usage descriptions, and with `urlScheme` the URL type of `open-artifacts://` (and `open-artifact://`). */
export function infoPlistAdditions({ urlScheme = false, bundleId = 'dev.openartifact.desktop' } = {}) {
  if (!urlScheme) return { ...USAGE_DESCRIPTIONS };
  return {
    ...USAGE_DESCRIPTIONS,
    CFBundleURLTypes: [
      {
        CFBundleURLName: `${bundleId}.link`,
        CFBundleURLSchemes: [...SCHEMES],
        CFBundleTypeRole: 'Viewer',
      },
    ],
  };
}
