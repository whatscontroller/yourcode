export {};

declare global {
  interface Window {
    yourcode?: {
      server: { url: string; token: string; directory: string };
      platform: string;
      pickDirectory(): Promise<string | undefined>;
      openExternal(url: string): Promise<void>;
      reveal(target: string): Promise<void>;
      setTheme(theme: "dark" | "light" | "system"): Promise<void>;
      onMenu(callback: (action: string) => void): () => void;
    };
    __YOURCODE__?: { token?: string; url?: string };
  }
}
