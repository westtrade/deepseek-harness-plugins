/**
 * The wire protocol between this extension and the DSH host.
 *
 * The host owns the shapes (`dsh-browser-bridge/lib/bridge.js`); this file is
 * the extension's side of the same contract, so both ends can be read together.
 */

/** Bumped when a message shape changes. */
export const PROTOCOL_VERSION = 1;

/** What the extension sends once its socket is open. */
export interface HelloMessage {
	type: 'hello';
	protocol: number;
	extensionVersion: string;
	browser: {
		name: string;
		version: string;
		userAgent: string;
		platform: string;
	};
	capabilities: Record<string, boolean>;
}

/** The host's answer to a hello. */
export interface WelcomeMessage {
	type: 'welcome';
	protocol: number;
	sessionId: string;
	serverTime: number;
}

/** One call from the host. */
export interface RequestMessage {
	type: 'request';
	id: string;
	method: string;
	params: Record<string, unknown>;
	timeoutMs?: number;
}

/** The answer to one call. */
export interface ResultMessage {
	type: 'result';
	id: string;
	ok: boolean;
	result?: unknown;
	error?: { message: string; code?: string };
}

/** An unsolicited notification the host keeps for `browser_status`. */
export interface EventMessage {
	type: 'event';
	event: string;
	data?: Record<string, unknown>;
}

export type InboundMessage = WelcomeMessage | RequestMessage;
export type OutboundMessage = HelloMessage | ResultMessage | EventMessage;

/** A handler for one wire method. */
export type MethodHandler = (params: Record<string, unknown>) => Promise<unknown> | unknown;

/** A failed call, with a code the host can show. */
export class MethodError extends Error {
	code: string;

	constructor(message: string, code = 'failed') {
		super(message);
		this.name = 'MethodError';
		this.code = code;
	}
}
