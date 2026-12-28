import { App } from './App';
import { createStore } from './app/store';
import { browserSpeech } from './features/voice/speech';
import { engine } from './mock/hooks';
import { createMockTransport } from './mock/transport';

const store = createStore(createMockTransport(engine));
const speech = browserSpeech();

export function MockApp() {
  return <App store={store} speech={speech} />;
}
