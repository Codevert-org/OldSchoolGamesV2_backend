import { Logger } from '@nestjs/common';
import { EventsGateway } from '../events.gateway';
import { GameEventService } from '../Games/gamesEvents.service';
import { InvitationEventService } from '../invitations/invitationEvents.service';
import { UserEventService } from '../users/userEvents.service';
import { mockServer, mockSocket } from './socket.mock';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: jest.fn(),
}));

describe('EventsGateway', () => {
  const users = {
    handleConnection: jest.fn(),
    handleDisconnect: jest.fn(),
    handleUserList: jest.fn(),
  };
  const invitations = { handleInvitation: jest.fn() };
  const games = { handleGameEvent: jest.fn() };
  const { server } = mockServer();
  let gateway: EventsGateway;
  let client: ReturnType<typeof mockSocket>;

  beforeEach(() => {
    jest.clearAllMocks();
    gateway = new EventsGateway(
      users as unknown as UserEventService,
      invitations as unknown as InvitationEventService,
      games as unknown as GameEventService,
    );
    gateway.server = server;
    client = mockSocket({ id: 1, pseudo: 'Alice' });
  });

  it('should log its start', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    gateway.afterInit();
    expect(log).toHaveBeenCalledWith('Events gateway started');
  });

  it.each([
    'handleConnection' as const,
    'handleDisconnect' as const,
    'handleUserList' as const,
  ])('should delegate %s to the user service', async (method) => {
    await gateway[method](client);
    expect(users[method]).toHaveBeenCalledWith(client, server);
  });

  it('should announce a new user to everyone', () => {
    const user = { id: 3, pseudo: 'Eve', avatarUrl: 'eve.png' };
    gateway.notifyUserRegistered(user);
    expect(server.emit).toHaveBeenCalledWith('users', {
      eventType: 'registered',
      user,
    });
  });

  it('should forward a valid invitation', async () => {
    const data = { eventType: 'sent', toId: 2, game: 'morpion' };
    await gateway.handleInvitation(client, data);
    expect(invitations.handleInvitation).toHaveBeenCalledWith(
      client,
      expect.objectContaining(data),
      server,
    );
  });

  it('should forward a valid game event', async () => {
    const data = { eventType: 'play', roomName: 'morpion_1', cellName: 'c11' };
    await gateway.handleGame(client, data);
    expect(games.handleGameEvent).toHaveBeenCalledWith(
      client,
      server,
      expect.objectContaining(data),
    );
  });

  it.each([
    {
      name: 'an invalid value',
      data: { eventType: 'sent', toId: 'two' },
      message: 'Données incorrectes.\nDonnées invalides : toId',
    },
    {
      name: 'an unexpected property',
      data: { eventType: 'sent', admin: true },
      message: 'Données incorrectes.\nPropriétés inattendues : admin',
    },
  ])('should reject an invitation with $name', async ({ data, message }) => {
    await gateway.handleInvitation(client, data);
    expect(client.emit).toHaveBeenCalledWith('error', { message });
    expect(invitations.handleInvitation).not.toHaveBeenCalled();
  });

  it('should list every error of a rejected game event', async () => {
    await gateway.handleGame(client, { eventType: 'cheat', score: 99 });
    expect(client.emit).toHaveBeenCalledWith('error', {
      message:
        'Données incorrectes.\nPropriétés inattendues : score\nDonnées invalides : eventType, roomName',
    });
    expect(games.handleGameEvent).not.toHaveBeenCalled();
  });
});
