import { HubConnectionBuilder } from "@microsoft/signalr";

export interface BiQuoteHubConnection {
  start(): Promise<void>;
  stop(): Promise<void>;
  invoke<Result = unknown>(methodName: string, ...args: readonly unknown[]): Promise<Result>;
  on(methodName: string, handler: (payload: unknown) => void): void;
  onreconnecting(handler: (error?: Error) => void): void;
  onreconnected(handler: (connectionId?: string) => void): void;
  onclose(handler: (error?: Error) => void): void;
}

export type BiQuoteHubConnectionFactory = (hubUrl: string) => BiQuoteHubConnection;

export const createBiQuoteHubConnection: BiQuoteHubConnectionFactory = (hubUrl) => {
  const connection = new HubConnectionBuilder().withUrl(hubUrl).withAutomaticReconnect().build();
  return {
    start: () => connection.start(),
    stop: () => connection.stop(),
    invoke: <Result>(methodName: string, ...args: readonly unknown[]) =>
      connection.invoke<Result>(methodName, ...args),
    on: (methodName, handler) => connection.on(methodName, handler),
    onreconnecting: (handler) => connection.onreconnecting(handler),
    onreconnected: (handler) => connection.onreconnected(handler),
    onclose: (handler) => connection.onclose(handler),
  };
};
