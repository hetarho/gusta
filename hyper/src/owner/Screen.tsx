import type { Language } from '../i18n/strings';
import { bind, type Drawn, type Sources } from './bind';
import { PARTS, type PartProps } from './parts';

const refusals: Record<Language, Record<'invalid' | 'tooLarge', string>> = {
  en: {
    invalid: 'This screen cannot be shown: this version of the app cannot draw its definition.',
    tooLarge: 'This screen cannot be shown: it has too many parts to draw.',
  },
  ko: {
    invalid: '이 화면을 표시할 수 없습니다. 이 버전의 앱이 그릴 수 없는 화면 정의입니다.',
    tooLarge: '이 화면을 표시할 수 없습니다. 그릴 항목이 너무 많습니다.',
  },
};

type Handlers = Pick<PartProps, 'onAction' | 'onLink' | 'disabled'>;

function Part({ node, ...handlers }: { node: Drawn } & Handlers) {
  const Component = PARTS[node.part];
  return (
    <Component props={node.props} {...handlers}>
      {node.children.map((child, index) => <Part key={index} node={child} {...handlers} />)}
    </Component>
  );
}

/**
 * Draws an owner's screen, whole or not at all. It reaches the server through nothing: a button hands its request
 * text to `onAction` and a link its catalog target to `onLink`. `disabled` holds the buttons back, not the links.
 */
export function Screen({ lang, definition, sources, ...handlers }: {
  lang: Language; definition: unknown; sources: Sources;
} & Handlers) {
  const bound = bind(definition, sources);
  return (
    <div className="chat-scroll">
      <div className="px-3 pt-3">
        {'root' in bound ? <Part node={bound.root} {...handlers} /> : <p className="error" role="alert">{refusals[lang][bound.refused]}</p>}
      </div>
    </div>
  );
}
