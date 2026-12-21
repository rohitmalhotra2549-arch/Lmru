import { createFakeProvider } from '../src/services/gallery/fake';
import { nativeGalleryProvider } from '../src/services/gallery/provider';
import { reconcileIndex, STATUS_COPY } from '../src/services/gallery/sync';
import { decideIndexAction, fingerprintBytes, base64ToBytes } from '../src/services/gallery/dedupe';
import {
  ACCESS_LABEL,
  GALLERY_OPTIONS,
  canStartScan,
  computeGalleryAccess,
} from '../src/services/gallery/permissions';
import {
  cancelScan,
  pauseScan,
  resetScanControl,
  resumeScan,
  runScan,
  scanControlState,
  scanProgress,
} from '../src/services/gallery/scanner';
import {
  clearIndex,
  indexStats,
  loadIndex,
  loadScanState,
  removeRecord,
  saveScanState,
  vaultLocked,
} from '../src/services/gallery/store';
import * as security from '../src/services/security';

// A purpose-built page for the scanner lifecycle suite. It imports the exact
// production modules but avoids booting React, onboarding, unrelated services,
// and native APIs. The fake provider is only injected by the QA suite.
const galleryApi = {
  computeAccess: computeGalleryAccess,
  canStartScan,
  labels: ACCESS_LABEL,
  options: GALLERY_OPTIONS,
  nativeProvider: nativeGalleryProvider,
  fake: createFakeProvider,
  runScan,
  pauseScan,
  resumeScan,
  cancelScan,
  resetScanControl,
  scanControl: scanControlState,
  progress: scanProgress,
  index: loadIndex,
  indexStats,
  clearIndex,
  removeRecord,
  scanState: loadScanState,
  saveScanState,
  vaultLocked,
  decide: decideIndexAction,
  fingerprint: fingerprintBytes,
  base64ToBytes,
  reconcile: reconcileIndex,
  statusCopy: STATUS_COPY,
};

Object.assign(window, {
  __lmruGallery: galleryApi,
  __lmruSecurity: { security },
});
const status = document.querySelector<HTMLElement>('#status');
if (status) status.textContent = 'Gallery QA modules ready';
