import { Server, Socket } from 'socket.io';

export interface IMockUser {
  id: number;
  pseudo: string;
  invite?: string;
  invitationId?: number;
}

export function mockSocket(user?: IMockUser, handshake = {}) {
  return {
    user,
    handshake: { headers: {}, auth: {}, ...handshake },
    emit: jest.fn(),
    join: jest.fn(),
    disconnect: jest.fn(),
    broadcast: { emit: jest.fn() },
  } as unknown as jest.Mocked<Socket> & { user?: IMockUser };
}

export function mockServer(sockets: unknown[] = []) {
  const roomEmit = jest.fn();
  const server = {
    emit: jest.fn(),
    fetchSockets: jest.fn().mockResolvedValue(sockets),
    in: jest.fn(() => ({ fetchSockets: async () => sockets })),
    to: jest.fn(() => ({ emit: roomEmit })),
    socketsLeave: jest.fn(),
  } as unknown as jest.Mocked<Server>;
  return { server, roomEmit };
}
