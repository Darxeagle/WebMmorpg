import { Emitter } from '../core/emitter.js';

/** Capped so a long session does not grow this forever. */
export const MAX_MESSAGES = 200;

// Proximity chat history (ChatReceived). Events: 'message_added'(msg), 'cleared'. Port of chat_model.gd.
export class ChatModel extends Emitter {
    constructor() {
        super();
        /** Each: { senderId, senderName, text } */
        this.messages = [];
    }

    addMessage(msg) {
        this.messages.push(msg);
        if (this.messages.length > MAX_MESSAGES) this.messages.shift();
        this.emit('message_added', msg);
    }

    clear() {
        this.messages = [];
        this.emit('cleared');
    }
}

ChatModel.MAX_MESSAGES = MAX_MESSAGES;
