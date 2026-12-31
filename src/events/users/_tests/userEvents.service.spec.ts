import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { UserEventService } from '../userEvents.service';
import { GameEventService } from '../../Games/gamesEvents.service';
import { UsersService } from '../../../users/users.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { mockServer, mockSocket } from '../../_tests/socket.mock';

jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: jest.fn(),
}));

describe('UserEventService', () => {
  const invitation = { deleteMany: jest.fn(), findMany: jest.fn() };
  const jwt = { verify: jest.fn(), decode: jest.fn() };
  const getOne = jest.fn();
  const games = {
    hasActiveTimer: jest.fn(),
    cancelGraceTimer: jest.fn(),
    startGraceTimer: jest.fn(),
    getActiveRoomForUser: jest.fn(),
    getGameData: jest.fn(),
    getOpponentId: jest.fn(),
    annulMatch: jest.fn(),
  };
  const alice = { id: 1, pseudo: 'Alice' };
  const withToken = { auth: { token: 'good' } };
  let service: UserEventService;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    invitation.findMany.mockResolvedValue([]);
    jwt.decode.mockReturnValue({ userId: 1 });
    getOne.mockResolvedValue(alice);
    const module = await Test.createTestingModule({
      providers: [
        UserEventService,
        { provide: PrismaService, useValue: { invitation } },
        { provide: JwtService, useValue: jwt },
        { provide: UsersService, useValue: { getOne } },
        { provide: GameEventService, useValue: games },
      ],
    }).compile();
    service = module.get(UserEventService);
  });

  describe('handleConnection', () => {
    it.each([
      { from: 'auth', handshake: withToken },
      {
        from: 'headers',
        handshake: { headers: { authorization: 'Bearer good' } },
      },
    ])('should connect a user with a token from $from', async (scenario) => {
      const client = mockSocket(undefined, scenario.handshake);
      await service.handleConnection(client, mockServer([client]).server);

      expect(jwt.verify).toHaveBeenCalledWith('good', expect.anything());
      expect(getOne).toHaveBeenCalledWith(1);
      expect(client.user).toEqual(alice);
      expect(client.broadcast.emit).toHaveBeenCalledWith('users', {
        eventType: 'connected',
        user: alice,
      });
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('should disconnect a client without token', async () => {
      const client = mockSocket();
      await service.handleConnection(client, mockServer().server);

      expect(client.emit).toHaveBeenCalledWith('error', {
        error: 'Unauthorized',
        message: 'no token provided',
        code: 401,
      });
      expect(client.disconnect).toHaveBeenCalledTimes(1);
      expect(jwt.verify).not.toHaveBeenCalled();
    });

    it('should disconnect a client with an invalid token', async () => {
      jwt.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });
      const client = mockSocket(undefined, withToken);
      await service.handleConnection(client, mockServer().server);

      expect(client.emit).toHaveBeenCalledWith('error', {
        error: 'Unauthorized',
        message: 'Invalid or expired token',
        code: 401,
      });
      expect(client.disconnect).toHaveBeenCalledTimes(1);
      expect(client.user).toBeUndefined();
    });

    it('should disconnect a client whose token has no payload', async () => {
      jwt.decode.mockReturnValue(null);
      getOne.mockRejectedValue(new Error('not found'));
      const client = mockSocket(undefined, withToken);
      await service.handleConnection(client, mockServer().server);

      expect(getOne).toHaveBeenCalledWith(undefined);
      expect(client.disconnect).toHaveBeenCalledTimes(1);
    });

    describe('during the grace period', () => {
      const gameData = { turn: 'Alice', opponent: 'Bob', cells: {} };

      beforeEach(() => games.hasActiveTimer.mockReturnValue(true));

      it('should give the game back to the player', async () => {
        games.getActiveRoomForUser.mockReturnValue('morpion_5');
        games.getGameData.mockReturnValue(gameData);
        const client = mockSocket(undefined, withToken);
        await service.handleConnection(client, mockServer().server);

        expect(games.cancelGraceTimer).toHaveBeenCalledWith(1);
        expect(client.join).toHaveBeenCalledWith('morpion_5');
        expect(client.emit).toHaveBeenCalledWith('game', {
          eventType: 'getGameData',
          result: gameData,
        });
      });

      it('should join the room without data when there is none', async () => {
        games.getActiveRoomForUser.mockReturnValue('morpion_5');
        const client = mockSocket(undefined, withToken);
        await service.handleConnection(client, mockServer().server);

        expect(client.join).toHaveBeenCalledWith('morpion_5');
        expect(client.emit).not.toHaveBeenCalledWith('game', expect.anything());
      });

      it('should not join any room when the game is gone', async () => {
        const client = mockSocket(undefined, withToken);
        await service.handleConnection(client, mockServer().server);

        expect(games.cancelGraceTimer).toHaveBeenCalledWith(1);
        expect(client.join).not.toHaveBeenCalled();
      });
    });
  });

  describe('handleDisconnect', () => {
    it('should ignore an unauthenticated client', async () => {
      const client = mockSocket();
      await service.handleDisconnect(client, mockServer().server);
      expect(invitation.deleteMany).not.toHaveBeenCalled();
      expect(client.broadcast.emit).not.toHaveBeenCalled();
    });

    it('should delete the invitations and notify the other users', async () => {
      const client = mockSocket(alice);
      await service.handleDisconnect(client, mockServer().server);

      expect(invitation.deleteMany).toHaveBeenCalledWith({
        where: { OR: [{ fromId: 1 }, { toId: 1 }] },
      });
      expect(client.broadcast.emit).toHaveBeenCalledWith('users', {
        eventType: 'disconnected',
        user: 1,
      });
      expect(games.startGraceTimer).not.toHaveBeenCalled();
    });

    it('should start the grace period of a player', async () => {
      games.getActiveRoomForUser.mockReturnValue('morpion_5');
      games.getOpponentId.mockReturnValue(2);
      games.hasActiveTimer.mockReturnValue(false);
      const { server } = mockServer();
      await service.handleDisconnect(mockSocket(alice), server);

      expect(games.startGraceTimer).toHaveBeenCalledWith(1, server);
      expect(games.annulMatch).not.toHaveBeenCalled();
    });

    it('should annul the match when both players are gone', async () => {
      games.getActiveRoomForUser.mockReturnValue('morpion_5');
      games.getOpponentId.mockReturnValue(2);
      games.hasActiveTimer.mockReturnValue(true);
      await service.handleDisconnect(mockSocket(alice), mockServer().server);

      expect(games.cancelGraceTimer).toHaveBeenCalledWith(2);
      expect(games.annulMatch).toHaveBeenCalledWith('morpion_5');
      expect(games.startGraceTimer).not.toHaveBeenCalled();
    });
  });

  describe('handleUserList', () => {
    it('should list the connected users with their pending invitations', async () => {
      invitation.findMany.mockResolvedValue([
        { id: 5, fromId: 2, toId: 1 },
        { id: 6, fromId: 99, toId: 1 },
      ]);
      const client = mockSocket(alice);
      const bob = mockSocket({ id: 2, pseudo: 'Bob' });
      const { server } = mockServer([client, bob, mockSocket()]);
      await service.handleUserList(client, server);

      expect(invitation.findMany).toHaveBeenCalledWith({ where: { toId: 1 } });
      expect(client.emit).toHaveBeenCalledWith('userList', [
        alice,
        { id: 2, pseudo: 'Bob', invite: 'from', invitationId: 5 },
      ]);
    });

    it('should send nothing to an unauthenticated client', async () => {
      const client = mockSocket();
      await service.handleUserList(client, mockServer([client]).server);
      expect(client.emit).not.toHaveBeenCalled();
    });
  });
});
