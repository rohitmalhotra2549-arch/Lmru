/**
 * Browser helpers shared by the web fallbacks.
 *
 * A fallback must behave like the native bridge from the caller's point of
 * view: same envelope, same cancellations, same honesty. These helpers keep
 * that bookkeeping out of the individual bridges.
 */

import { bridgeFail, bridgeOk, type BridgeResult } from './types';

/** Open a native file input and resolve with the chosen files. */
export function pickBrowserFiles(options: {
  accept?: string;
  multiple?: boolean;
  /** `webkitdirectory` — the closest browser equivalent of a folder grant. */
  directory?: boolean;
}): Promise<BridgeResult<File[]>> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(bridgeFail('unsupported', 'No file picker is available here.', 'browser'));
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    if (options.accept) input.accept = options.accept;
    if (options.multiple) input.multiple = true;
    if (options.directory) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);

    let settled = false;
    const finish = (result: BridgeResult<File[]>) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(result);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      if (files.length === 0) {
        finish(bridgeFail('cancelled', 'No file was chosen.', 'browser'));
        return;
      }
      finish(bridgeOk(files, 'browser'));
    });

    // A dismissed file dialog fires no reliable event; `focus` on the window
    // shortly after is the portable signal that the user came back.
    window.addEventListener(
      'focus',
      () => {
        window.setTimeout(() => {
          if (!settled) finish(bridgeFail('cancelled', 'No file was chosen.', 'browser'));
        }, 1200);
      },
      { once: true },
    );

    input.click();
  });
}

/** Read a small text file without inventing content for binary ones. */
export async function readBrowserText(
  file: File,
  maxBytes = 512 * 1024,
): Promise<{ text?: string; truncated: boolean }> {
  const looksText =
    file.type.startsWith('text/') ||
    /\.(txt|md|csv|json|log|srt|vtt|html?|xml|ya?ml)$/i.test(file.name);
  if (!looksText) return { truncated: false };
  const slice = file.slice(0, maxBytes);
  const text = await slice.text();
  return { text, truncated: file.size > maxBytes };
}
