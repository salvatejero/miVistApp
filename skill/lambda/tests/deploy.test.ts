import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo JavaScript de scripts/
import { mergeManifest } from '../../../scripts/hosted-manifest.mjs';
import ours from '../../skill-package/skill.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isScreenId } from '../src/apl/screens';

const packagesDir = join(__dirname, '../../skill-package/dataStorePackages');

const hosted = {
  manifest: {
    manifestVersion: '1.0',
    apis: {
      custom: {
        endpoint: { uri: 'arn:aws:lambda:eu-west-1:000000000000:function:ejemplo' },
        regions: { EU: { endpoint: { uri: 'arn:aws:lambda:eu-west-1:000000000000:function:ejemplo' } } },
      },
    },
    publishingInformation: { locales: { 'es-ES': { name: 'Nombre viejo' } } },
    privacyAndCompliance: { allowsPurchases: false },
  },
};

describe('despliegue en Alexa-hosted', () => {
  it('conserva el endpoint de la Lambda de Alexa-hosted y toma el resto del repo', () => {
    const merged = mergeManifest(ours, hosted);
    expect(merged.manifest.apis.custom.endpoint).toEqual(hosted.manifest.apis.custom.endpoint);
    expect(merged.manifest.apis.custom.regions).toEqual(hosted.manifest.apis.custom.regions);
    expect(merged.manifest.apis.custom.interfaces).toEqual(ours.manifest.apis.custom.interfaces);
    expect(merged.manifest.publishingInformation.locales['es-ES'].name).toBe('Mi VistApp');
    expect(merged.manifest.privacyAndCompliance).toEqual({ allowsPurchases: false });
  });

  it('cada widget declarado existe, se ofrece en es-ES y su toque abre una pantalla de la skill', () => {
    const interfaces = ours.manifest.apis.custom.interfaces as { type: string; packages?: { id: string }[] }[];
    const ids = interfaces.find((i) => i.type === 'ALEXA_DATASTORE_PACKAGEMANAGER')?.packages?.map((p) => p.id) ?? [];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const dir = join(packagesDir, id);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      expect(manifest.manifest.id).toBe(id);
      // Sin es-ES el widget no aparece en un Echo en español (probado en el dispositivo).
      expect(Object.keys(manifest.publishingInformation.locales)).toContain('es-ES');
      const onPress = JSON.parse(readFileSync(join(dir, 'documents', 'document.json'), 'utf8')).mainTemplate.items[0].onPress[0];
      expect(onPress.type).toBe('SendEvent');
      expect(onPress.arguments[0]).toBe('navigate');
      expect(isScreenId(onPress.arguments[1])).toBe(true);
    }
  });

  it('no modifica el manifiesto del repo', () => {
    const before = JSON.stringify(ours);
    mergeManifest(ours, hosted);
    expect(JSON.stringify(ours)).toBe(before);
  });
});
