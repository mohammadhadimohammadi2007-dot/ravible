"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { ClientToServer, ServerToClient } from "./events";

type TypedSocket = Socket<ServerToClient, ClientToServer>;

let socketSingleton: TypedSocket | null = null;

/**
 * Where the browser reaches the Socket.IO server.
 *
 *   • Production: nginx proxies `/api/socket/` to the dedicated `socket`
 *     upstream, so the browser just hits the SAME origin as the app — no
 *     port swap, no cross-origin request. `NEXT_PUBLIC_SOCKET_URL` can
 *     still override this for split-host deployments.
 *   • Dev (`npm run dev` + `npm run socket`): Next runs on :3000, the
 *     socket server on :3001. Set `NEXT_PUBLIC_SOCKET_URL=http://localhost:3001`
 *     in `.env.local` to point the browser at it — otherwise same-origin
 *     goes to :3000 and the socket handshake 404s.
 */
function socketUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SOCKET_URL;
  if (configured) return configured;
  if (typeof window === "undefined") return "http://localhost:3000";
  // Same-origin — nginx handles routing to the socket container.
  return window.location.origin;
}

export function getSocket(): TypedSocket {
  // The old check (`socketSingleton && socketSingleton.connected`) minted a
  // fresh socket every time an unconnected instance was requested — which is
  // routine, since socket.io transitions through `disconnected` state during
  // reconnect backoff. Concurrent callers would each get their own socket,
  // leaking the previous ones (still holding onto reconnect timers, cookie
  // handshakes, and event listeners). Return the singleton once created,
  // regardless of connection state, and let socket.io's built-in
  // reconnection drive its lifecycle.
  if (socketSingleton) return socketSingleton;
  socketSingleton = io(socketUrl(), {
    path: "/api/socket",
    withCredentials: true,
    // Poll first, then upgrade to WebSocket. The previous order —
    // websocket first — is faster on a healthy network but wedges on
    // the Iranian ISP paths where the middlebox strips the `Upgrade`
    // header: the WebSocket attempt hangs, socket.io does eventually
    // retry with polling on the next reconnect, but in the meantime
    // the client sits with `connected===false` and every page shows
    // "Offline · reconnecting to chat server…" until a retry backs off
    // far enough to succeed. Polling-first starts the session on the
    // reliable transport in one round trip; if the network happens to
    // permit WebSocket, socket.io upgrades on its own.
    transports: ["polling", "websocket"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    // Don't open the connection eagerly — components call `.connect()`
    // themselves via `useSocketConnected` when they actually need the pipe.
    // Otherwise every anonymous visit to the marketing landing opened a
    // socket that couldn't even authenticate.
    autoConnect: false,
  }) as TypedSocket;
  return socketSingleton;
}

/**
 * Reset — for tests and forced sign-out flows. Disconnects and forgets the
 * singleton so the next `getSocket()` call starts fresh with the current
 * cookie jar (post-login).
 */
export function resetSocket() {
  if (socketSingleton) {
    try {
      socketSingleton.disconnect();
    } catch {
      /* already dead */
    }
    socketSingleton = null;
  }
}

/**
 * Room subscription hook. Auto-joins on mount, leaves on unmount.
 *
 * For a private room the server demands the invite code on `room:join` just
 * like the REST route does — the page picks it out of `?invite=` and hands it
 * down. Members and the host don't need it (their membership row is proof),
 * so it's optional.
 */
export function useRoomSocket(roomId: string, inviteCode?: string | null) {
  const socket = useMemo(() => getSocket(), []);
  const [connected, setConnected] = useState(socket.connected);
  const [error, setError] = useState<string | null>(null);
  const joinedRef = useRef(false);

  useEffect(() => {
    if (!roomId) return;
    const onConnect = () => {
      setConnected(true);
      setError(null);
      socket.emit("room:join", roomId, inviteCode ?? null, (ok, msg) => {
        if (!ok) setError(msg ?? "join_failed");
      });
      joinedRef.current = true;
    };
    const onDisconnect = () => setConnected(false);
    const onConnectError = (e: Error) => setError(e.message);

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);

    // With `autoConnect: false` on the singleton, callers own the open. If
    // we're already connected (another component opened it), fire the join
    // handshake immediately; otherwise ask socket.io to dial and the
    // `connect` listener above will take it from there.
    if (socket.connected) onConnect();
    else socket.connect();

    return () => {
      if (joinedRef.current) socket.emit("room:leave", roomId);
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
    };
  }, [roomId, inviteCode, socket]);

  return { socket, connected, error };
}
