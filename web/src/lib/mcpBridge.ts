import { App, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { DashboardSnapshot } from './types';

export const isEmbeddedMcpApp =
  typeof window !== 'undefined' && window.parent !== window;

let mcpApp: App | null = null;
let connectPromise: Promise<App | null> | null = null;

type SnapshotListener = (snap: DashboardSnapshot) => void;
type ThemeListener = (theme: 'dark' | 'light') => void;
type TabListener = (tab: string) => void;

const snapshotListeners = new Set<SnapshotListener>();
const themeListeners = new Set<ThemeListener>();
const tabListeners = new Set<TabListener>();

export function onMcpSnapshot(fn: SnapshotListener): () => void {
  snapshotListeners.add(fn);
  return () => snapshotListeners.delete(fn);
}

export function onMcpTheme(fn: ThemeListener): () => void {
  themeListeners.add(fn);
  return () => themeListeners.delete(fn);
}

export function onMcpInitialTab(fn: TabListener): () => void {
  tabListeners.add(fn);
  return () => tabListeners.delete(fn);
}

export async function connectMcpApp(): Promise<App | null> {
  if (!isEmbeddedMcpApp) return null;
  if (mcpApp) return mcpApp;
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    try {
      const app = new App({ name: 'AI Hub', version: '3.0.0' }, {});
      app.ontoolinput = ({ arguments: args }) => {
        const tab = (args as Record<string, unknown> | undefined)?.tab;
        if (typeof tab === 'string' && tab) {
          tabListeners.forEach((fn) => fn(tab));
        }
      };
      app.ontoolresult = (result) => {
        const sc = result?.structuredContent as (DashboardSnapshot & { initialTab?: string }) | undefined;
        if (sc && typeof sc.initialTab === 'string' && sc.initialTab) {
          tabListeners.forEach((fn) => fn(sc.initialTab!));
        }
        if (sc && Array.isArray(sc.agents)) {
          snapshotListeners.forEach((fn) => fn(sc));
        }
      };
      app.onhostcontextchanged = (ctx) => {
        if (ctx?.theme === 'light' || ctx?.theme === 'dark') {
          themeListeners.forEach((fn) => fn(ctx.theme as 'dark' | 'light'));
        }
        if (ctx?.styles?.variables) {
          applyHostStyleVariables(ctx.styles.variables);
        }
      };

      await app.connect();
      const ctx = app.getHostContext();
      if (ctx?.theme === 'light' || ctx?.theme === 'dark') {
        themeListeners.forEach((fn) => fn(ctx.theme as 'dark' | 'light'));
      }
      if (ctx?.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
      mcpApp = app;
      return app;
    } catch {
      // Clear cached failed promise so future calls/polls can retry cleanly
      connectPromise = null;
      return null;
    }
  })();

  return connectPromise;
}

export async function callMcpTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const app = await connectMcpApp();
  if (!app) {
    throw new Error('MCP App host bridge unavailable');
  }
  const result = await app.callServerTool({ name, arguments: args });
  if (result?.isError) {
    const firstText = result.content?.find(
      (c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string'
    );
    throw new Error(firstText?.text || `MCP tool ${name} failed`);
  }
  if (result?.structuredContent !== undefined) {
    return result.structuredContent as T;
  }
  const firstText = result?.content?.find(
    (c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string'
  );
  if (firstText?.text) {
    try {
      return JSON.parse(firstText.text) as T;
    } catch {
      return { text: firstText.text } as unknown as T;
    }
  }
  return {} as T;
}
