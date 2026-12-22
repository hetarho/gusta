import { App } from './App';
import { createStore } from './app/store';
import { engine } from './mock/hooks';
import { createMockTransport } from './mock/transport';

const store = createStore(createMockTransport(engine));

export function MockApp() {
  return <App store={store} />;
}
