import { t, type Language } from '../../i18n/strings';

const words = { in: 'signedIn', out: 'signedOut', unknown: 'signInUnknown' } as const;

// The one mark for an account's sign-in state. The theme file draws it by data-state.
export function SignInState({ lang, state, text }: { lang: Language; state: keyof typeof words; text?: string }) {
  return <span className="sign-in-state" data-state={state}>{text ?? t(lang, words[state])}</span>;
}
