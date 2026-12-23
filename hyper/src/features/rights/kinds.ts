import { t, type Language } from '../../i18n/strings';

const kindKeys = {
  containers: 'kindContainers', 'system-package': 'kindSystemPackage', 'network-port': 'kindNetworkPort', other: 'kindOther',
} as const;

export const kindName = (lang: Language, kind: string) =>
  Object.hasOwn(kindKeys, kind) ? t(lang, kindKeys[kind as keyof typeof kindKeys]) : kind;
