/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/
import {
  GoogleGenAI,
  LiveCallbacks,
  LiveClientToolResponse,
  LiveConnectConfig,
  LiveServerContent,
  LiveServerMessage,
  LiveServerToolCall,
  LiveServerToolCallCancellation,
  Part,
  Session,
} from "../genaiProxy";
import EventEmitter from 'eventemitter3';
import { DEFAULT_LIVE_API_MODEL } from './constants';
import { difference } from 'lodash';
import { base64ToArrayBuffer } from './utils';

/**
 * Represents a single log entry in the system.
 * Used for tracking and displaying system events, messages, and errors.
 */
export interface StreamingLog {
  // Optional count for repeated log entries
  count?: number;
  // Optional additional data associated with the log
  data?: unknown;
  // Timestamp of when the log was created
  date: Date;
  // The log message content
  message: string | object;
  // The type/category of the log entry
  type: string;
}

/**
 * Event types that can be emitted by the MultimodalLiveClient.
 * Each event corresponds to a specific message from GenAI or client state change.
 */
export interface LiveClientEventTypes {
  // Emitted when audio data is received
  audio: (data: ArrayBuffer) => void;
  // Emitted when the connection closes
  close: (event: CloseEvent) => void;
  // Emitted when content is received from the server
  content: (data: LiveServerContent) => void;
  // Emitted when an error occurs
  error: (e: ErrorEvent) => void;
  // Emitted when the server interrupts the current generation
  interrupted: () => void;
  // Emitted for logging events
  log: (log: StreamingLog) => void;
  // Emitted when the connection opens
  open: () => void;
  // Emitted when the initial setup is complete
  setupcomplete: () => void;
  // Emitted when a tool call is received
  toolcall: (toolCall: LiveServerToolCall) => void;
  // Emitted when a tool call is cancelled
  toolcallcancellation: (
    toolcallCancellation: LiveServerToolCallCancellation
  ) => void;
  // Emitted when the current turn is complete
  turncomplete: () => void;
  transcript: (entry: { role: 'user' | 'assistant'; text: string }) => void;
  ownerstatus: (status: { verified: boolean }) => void;
}

export class GenAILiveClient extends EventEmitter<LiveClientEventTypes> {
  public readonly model: string = DEFAULT_LIVE_API_MODEL;

  private readonly apiKey: string;
  protected client: GoogleGenAI | null = null;
  protected session?: Session;

  private sessionSeq = 0;
  private _status: 'connected' | 'disconnected' | 'connecting' = 'disconnected';
  public get status() {
    return this._status;
  }

  /**
   * Creates a new GenAILiveClient instance without eagerly initializing network clients.
   * @param apiKey - Optional API key placeholder for server-side proxy
   * @param model - Optional model name to override the default model
   */
  constructor(apiKey: string = '', model?: string) {
    super();
    if (model) this.model = model;
    this.apiKey = apiKey || 'server-side';
  }

  private getClient(): GoogleGenAI | null {
    if (this.client) return this.client;
    try {
      this.client = new GoogleGenAI({
        apiKey: this.apiKey,
      });
      return this.client;
    } catch (e) {
      console.error('Error initializing GenAI client:', e);
      return null;
    }
  }

  public async connect(
    config: LiveConnectConfig,
    idToken?: string,
    options?: { skipOwnerGreeting?: boolean }
  ): Promise<boolean> {
    if (this._status === 'connected' || this._status === 'connecting') {
      return false;
    }

    const client = this.getClient();
    if (!client) {
      this.emit(
        'error',
        new ErrorEvent('error', {
          message: 'تعذر تهيئة خدمة الاتصال الصوتي حالياً. تأكد من إعداد مفتاح API على الخادم.',
        })
      );
      return false;
    }

    const seq = ++this.sessionSeq;
    this._status = 'connecting';
    const isStale = () => seq !== this.sessionSeq;
    const callbacks: LiveCallbacks = {
      onopen: () => {
        if (!isStale()) this.onOpen();
      },
      onmessage: (msg: LiveServerMessage) => {
        if (!isStale()) this.onMessage(msg);
      },
      onerror: (e: ErrorEvent | Error) => {
        if (!isStale()) this.onError(e);
      },
      onclose: (e: CloseEvent) => {
        if (!isStale()) this.onClose(e);
      },
      onOwnerStatus: (status: { verified: boolean }) => {
        if (!isStale()) this.emit('ownerstatus', { verified: status?.verified === true });
      },
    };

    try {
      const session = await client.live.connect({
        model: this.model,
        config: {
          ...config,
        },
        idToken,
        skipOwnerGreeting: options?.skipOwnerGreeting === true,
        callbacks,
      });
      if (isStale()) {
        session?.close?.();
        return false;
      }
      this.session = session;
    } catch (e: any) {
      if (isStale() || e?.message === 'CLIENT_ABORTED') {
        return false;
      }
      this._status = 'disconnected';
      this.session = undefined;
      const msg = e?.message || 'تعذر الاتصال بالمساعد الصوتي حالياً.';
      this.emit('error', new ErrorEvent('error', { message: msg, error: e }));
      return false;
    }

    this._status = 'connected';
    return true;
  }

  public disconnect() {
    this.sessionSeq += 1;
    const prev = this.session;
    this.session = undefined;
    this._status = 'disconnected';
    try {
      prev?.close();
    } catch {}

    this.log('client.close', `Disconnected`);
    return true;
  }

  public send(parts: Part | Part[], turnComplete: boolean = true) {
    if (this._status !== 'connected' || !this.session) {
      return;
    }
    this.session.sendClientContent({ turns: parts, turnComplete });
    this.log(`client.send`, parts);
  }

  public sendRealtimeInput(chunks: Array<{ mimeType: string; data: string }>) {
    if (this._status !== 'connected' || !this.session) {
      return;
    }
    chunks.forEach(chunk => {
      this.session!.sendRealtimeInput({ media: chunk });
    });

    let hasAudio = false;
    let hasVideo = false;
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      if (ch.mimeType.includes('audio')) hasAudio = true;
      if (ch.mimeType.includes('image')) hasVideo = true;
      if (hasAudio && hasVideo) break;
    }

    let message = 'unknown';
    if (hasAudio && hasVideo) message = 'audio + video';
    else if (hasAudio) message = 'audio';
    else if (hasVideo) message = 'video';
    this.log(`client.realtimeInput`, message);
  }

  public sendToolResponse(toolResponse: LiveClientToolResponse) {
    if (this._status !== 'connected' || !this.session) {
      this.emit('error', new ErrorEvent('Client is not connected'));
      return;
    }
    if (
      toolResponse.functionResponses &&
      toolResponse.functionResponses.length
    ) {
      this.session.sendToolResponse({
        functionResponses: toolResponse.functionResponses!,
      });
    }

    this.log(`client.toolResponse`, { toolResponse });
  }

  protected onMessage(message: LiveServerMessage) {
    if (message.setupComplete) {
      this.emit('setupcomplete');
      return;
    }
    if (message.toolCall) {
      this.log('server.toolCall', message);
      this.emit('toolcall', message.toolCall);
      return;
    }
    if (message.toolCallCancellation) {
      this.log('receive.toolCallCancellation', message);
      this.emit('toolcallcancellation', message.toolCallCancellation);
      return;
    }

    if (message.serverContent) {
      const { serverContent } = message;
      const inputText = serverContent.inputTranscription?.text;
      const outputText = serverContent.outputTranscription?.text;
      if (typeof inputText === 'string' && inputText) this.emit('transcript', { role: 'user', text: inputText });
      if (typeof outputText === 'string' && outputText) this.emit('transcript', { role: 'assistant', text: outputText });
      if (Boolean(serverContent.interrupted)) {
        this.log('receive.serverContent', 'interrupted');
        this.emit('interrupted');
        return;
      }
      if (Boolean(serverContent.turnComplete)) {
        this.log('server.send', 'turnComplete');
        this.emit('turncomplete');
      }

      if (serverContent.modelTurn) {
        let parts: Part[] = serverContent.modelTurn.parts || [];

        const audioParts = parts.filter(p =>
          p.inlineData?.mimeType?.startsWith('audio/pcm')
        );
        const base64s = audioParts.map(p => p.inlineData?.data);
        const otherParts = difference(parts, audioParts);

        base64s.forEach(b64 => {
          if (b64) {
            const data = base64ToArrayBuffer(b64);
            this.emit('audio', data);
            this.log(`server.audio`, `buffer (${data.byteLength})`);
          }
        });
        if (!otherParts.length) {
          return;
        }

        parts = otherParts;

        const content: LiveServerContent = { modelTurn: { parts } };
        this.emit('content', content);
        this.log(`server.content`, message);
      } else if (!inputText && !outputText && !serverContent.turnComplete) {
        console.log('received unmatched message', message);
      }
    }
  }

  protected onError(e: ErrorEvent | Error) {
    this._status = 'disconnected';
    console.error('error:', e);

    const errEvent =
      e instanceof ErrorEvent
        ? e
        : new ErrorEvent('error', {
            message: e?.message || 'حدث خطأ في الاتصال الصوتي.',
            error: e,
          });
    const message = `Could not connect to GenAI Live: ${errEvent.message}`;
    this.log(`server.${errEvent.type}`, message);
    this.emit('error', errEvent);
  }

  protected onOpen() {
    this._status = 'connected';
    this.emit('open');
  }

  protected onClose(e: CloseEvent) {
    this._status = 'disconnected';
    let reason = e.reason || '';
    if (reason.toLowerCase().includes('error')) {
      const prelude = 'ERROR]';
      const preludeIndex = reason.indexOf(prelude);
      if (preludeIndex > 0) {
        reason = reason.slice(preludeIndex + prelude.length + 1, Infinity);
      }
    }

    this.log(
      `server.${e.type}`,
      `disconnected ${reason ? `with reason: ${reason}` : ``}`
    );
    this.emit('close', e);
  }

  /**
   * Internal method to emit a log event.
   * @param type - Log type
   * @param message - Log message
   */
  protected log(type: string, message: string | object) {
    this.emit('log', {
      type,
      message,
      date: new Date(),
    });
  }
}
