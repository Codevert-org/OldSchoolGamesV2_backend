import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { GameEventService } from '../gamesEvents.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { mockServer, mockSocket } from '../../_tests/socket.mock';

jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: jest.fn(),
}));

const ROOM = 'morpion_1';
const GRACE_PERIOD_MS = 10_000;
const PLAYERS = { player1Id: 1, player2Id: 2 };

describe('GameEventService', () => {
  const create = jest.fn();
  let service: GameEventService;
  let alice: ReturnType<typeof mockSocket>;
  let bob: ReturnType<typeof mockSocket>;
  let server: ReturnType<typeof mockServer>['server'];
  let roomEmit: jest.Mock;

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  beforeEach(async () => {
    jest.useFakeTimers();
    create.mockReset().mockResolvedValue({});
    alice = mockSocket({ id: 1, pseudo: 'Alice' });
    bob = mockSocket({ id: 2, pseudo: 'Bob' });
    ({ server, roomEmit } = mockServer([alice, bob]));
    const module = await Test.createTestingModule({
      providers: [
        GameEventService,
        { provide: PrismaService, useValue: { gameMatch: { create } } },
      ],
    }).compile();
    service = module.get(GameEventService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const play = (socket: typeof alice, cellName: string, roomName = ROOM) =>
    service.handleGameEvent(socket, server, {
      roomName,
      eventType: 'play',
      cellName,
    });

  const playAll = async (cells: string[]) => {
    for (const [i, cell] of cells.entries()) {
      await play(i % 2 === 0 ? alice : bob, cell);
    }
  };

  describe('handleGameCreation', () => {
    it.each(['morpion', 'puissance4', 'reversi'])(
      'should create a %s game between the two sockets of the room',
      async (game) => {
        await service.handleGameCreation(server, game, 7);

        expect(server.in).toHaveBeenCalledWith(`${game}_7`);
        expect(service.getActiveRoomForUser(1)).toBe(`${game}_7`);
        expect(service.getActiveRoomForUser(2)).toBe(`${game}_7`);
      },
    );

    it('should reject an unknown game', async () => {
      await expect(
        service.handleGameCreation(server, 'tetris', 1),
      ).rejects.toThrow('Game tetris not found in game registry');
    });

    it('should reject a room without two players', async () => {
      const { server: lonelyServer } = mockServer([alice]);
      await expect(
        service.handleGameCreation(lonelyServer, 'morpion', 1),
      ).rejects.toThrow('Room morpion_1 does not have 2 players');
      expect(service.getActiveRoomForUser(1)).toBeUndefined();
    });
  });

  describe('game lookups', () => {
    beforeEach(() => service.handleGameCreation(server, 'morpion', 1));

    it('should return the opponent id of each player', () => {
      expect(service.getOpponentId(ROOM, 1)).toBe(2);
      expect(service.getOpponentId(ROOM, 2)).toBe(1);
    });

    it('should return the game data seen by a player', () => {
      const data = service.getGameData(ROOM, 'Bob');
      expect(data.turn).toBe('Alice');
      expect(data.opponent).toBe('Alice');
      expect(Object.keys(data.cells)).toHaveLength(9);
    });

    it('should return undefined for an unknown room or user', () => {
      expect(service.getOpponentId('morpion_99', 1)).toBeUndefined();
      expect(service.getGameData('morpion_99', 'Alice')).toBeUndefined();
      expect(service.getActiveRoomForUser(99)).toBeUndefined();
    });

    it('should forget an annulled match without saving it', () => {
      service.annulMatch(ROOM);
      expect(service.getActiveRoomForUser(1)).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('grace timer', () => {
    beforeEach(() => service.handleGameCreation(server, 'morpion', 1));

    it.each([
      { leaver: 1, winner: 2 },
      { leaver: 2, winner: 1 },
    ])(
      'should record a forfeit when player $leaver does not come back',
      async ({ leaver, winner }) => {
        service.startGraceTimer(leaver, server);
        expect(service.hasActiveTimer(leaver)).toBe(true);

        await jest.advanceTimersByTimeAsync(GRACE_PERIOD_MS - 1);
        expect(create).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);

        expect(create).toHaveBeenCalledWith({
          data: {
            ...PLAYERS,
            game: 'morpion',
            winnerId: winner,
            loserId: leaver,
          },
        });
        expect(server.to).toHaveBeenCalledWith(ROOM);
        expect(roomEmit).toHaveBeenCalledWith('game', { eventType: 'leave' });
        expect(server.socketsLeave).toHaveBeenCalledWith(ROOM);
        expect(service.hasActiveTimer(leaver)).toBe(false);
        expect(service.getActiveRoomForUser(leaver)).toBeUndefined();
      },
    );

    it('should not record a forfeit when the timer is cancelled', async () => {
      service.startGraceTimer(1, server);
      service.cancelGraceTimer(1);
      await jest.advanceTimersByTimeAsync(GRACE_PERIOD_MS);

      expect(service.hasActiveTimer(1)).toBe(false);
      expect(create).not.toHaveBeenCalled();
    });

    it('should not record a forfeit when the game is already over', async () => {
      service.startGraceTimer(1, server);
      service.annulMatch(ROOM);
      await jest.advanceTimersByTimeAsync(GRACE_PERIOD_MS);

      expect(service.hasActiveTimer(1)).toBe(false);
      expect(create).not.toHaveBeenCalled();
    });

    it('should ignore a user who is not playing', () => {
      service.startGraceTimer(99, server);
      expect(service.hasActiveTimer(99)).toBe(false);
    });
  });

  describe('handleGameEvent', () => {
    beforeEach(() => service.handleGameCreation(server, 'morpion', 1));

    it('should reject an event without room name', async () => {
      await service.handleGameEvent(alice, server, {
        roomName: '',
        eventType: 'play',
      });
      expect(alice.emit).toHaveBeenCalledWith('game', {
        eventType: 'play',
        error: 'roomName manquant',
      });
    });

    it('should ignore an unknown event type', async () => {
      await service.handleGameEvent(alice, server, {
        roomName: ROOM,
        eventType: 'dance' as 'play',
      });
      expect(alice.emit).not.toHaveBeenCalled();
      expect(roomEmit).not.toHaveBeenCalled();
    });

    describe('from a user who is not a player of the room', () => {
      const eve = () => mockSocket({ id: 3, pseudo: 'Eve' });
      const send = async (eventType: 'play' | 'reload' | 'leave') => {
        const socket = eve();
        await service.handleGameEvent(socket, server, {
          roomName: ROOM,
          eventType,
          cellName: 'c11',
        });
        return socket;
      };

      it('should not end the game on leave', async () => {
        await send('leave');

        expect(service.getActiveRoomForUser(1)).toBe(ROOM);
        expect(server.socketsLeave).not.toHaveBeenCalled();
        expect(alice.emit).not.toHaveBeenCalled();
        expect(bob.emit).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
      });

      it.each(['play', 'reload'] as const)(
        'should answer %s only to them',
        async (eventType) => {
          const socket = await send(eventType);
          expect(socket.emit).toHaveBeenCalledWith('game', {
            eventType,
            error: 'Partie introuvable',
          });
          expect(roomEmit).not.toHaveBeenCalled();
        },
      );

      it('should not reveal the game data', async () => {
        const socket = eve();
        await service.handleGameEvent(socket, server, {
          roomName: ROOM,
          eventType: 'getGameData',
        });
        expect(socket.emit).toHaveBeenCalledWith(
          'game',
          expect.objectContaining({ code: 404 }),
        );
      });
    });

    describe('getGameData', () => {
      it('should send the game data to the requesting player only', async () => {
        await service.handleGameEvent(alice, server, {
          roomName: ROOM,
          eventType: 'getGameData',
        });
        expect(alice.emit).toHaveBeenCalledWith('game', {
          eventType: 'getGameData',
          result: service.getGameData(ROOM, 'Alice'),
        });
        expect(roomEmit).not.toHaveBeenCalled();
      });

      it('should answer 404 for an unknown room', async () => {
        await service.handleGameEvent(alice, server, {
          roomName: 'morpion_99',
          eventType: 'getGameData',
        });
        expect(alice.emit).toHaveBeenCalledWith(
          'game',
          expect.objectContaining({ error: 'Not Found', code: 404 }),
        );
      });
    });

    describe('play', () => {
      it('should broadcast the move to the room', async () => {
        await play(alice, 'c11');

        expect(server.to).toHaveBeenCalledWith(ROOM);
        expect(roomEmit).toHaveBeenCalledWith('game', {
          eventType: 'play',
          result: expect.objectContaining({
            turn: 'Bob',
            token: 'X',
            cellToDraw: 'c11',
            result: false,
          }),
        });
        expect(create).not.toHaveBeenCalled();
      });

      it('should report an unknown room to the player', async () => {
        await play(alice, 'c11', 'morpion_99');
        expect(alice.emit).toHaveBeenCalledWith('game', {
          eventType: 'play',
          error: 'Partie introuvable',
        });
      });

      it.each([
        {
          name: 'player 1',
          cells: ['c11', 'c21', 'c12', 'c22', 'c13'],
          saved: { game: 'morpion', winnerId: 1, loserId: 2 },
        },
        {
          name: 'player 2',
          cells: ['c11', 'c21', 'c12', 'c22', 'c33', 'c23'],
          saved: { game: 'morpion', winnerId: 2, loserId: 1 },
        },
        {
          name: 'nobody',
          cells: [
            ...['c11', 'c12', 'c13', 'c22', 'c21'],
            ...['c23', 'c32', 'c31', 'c33'],
          ],
          saved: { game: 'morpion', draw: true },
        },
      ])('should save the match won by $name', async ({ cells, saved }) => {
        await playAll(cells);
        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith({
          data: { ...PLAYERS, ...saved },
        });
      });

      it('should cancel the grace timers when the game ends', async () => {
        service.startGraceTimer(2, server);
        await playAll(['c11', 'c21', 'c12', 'c22', 'c13']);
        expect(service.hasActiveTimer(2)).toBe(false);
      });
    });

    describe('leave', () => {
      const leave = (socket: typeof alice, roomName = ROOM) =>
        service.handleGameEvent(socket, server, {
          roomName,
          eventType: 'leave',
        });

      it.each([
        { leaver: 'Alice', winnerId: 2, loserId: 1 },
        { leaver: 'Bob', winnerId: 1, loserId: 2 },
      ])(
        'should record a defeat for $leaver and notify the opponent',
        async ({ leaver, winnerId, loserId }) => {
          const [socket, opponent] =
            leaver === 'Alice' ? [alice, bob] : [bob, alice];
          service.startGraceTimer(winnerId, server);

          await leave(socket);

          expect(opponent.emit).toHaveBeenCalledWith('game', {
            eventType: 'leave',
          });
          expect(socket.emit).not.toHaveBeenCalled();
          expect(server.socketsLeave).toHaveBeenCalledWith(ROOM);
          expect(create).toHaveBeenCalledWith({
            data: { ...PLAYERS, game: 'morpion', winnerId, loserId },
          });
          expect(service.hasActiveTimer(winnerId)).toBe(false);
          expect(service.getActiveRoomForUser(1)).toBeUndefined();
        },
      );

      it('should not record a second result once the game is over', async () => {
        await playAll(['c11', 'c21', 'c12', 'c22', 'c13']);
        create.mockClear();
        await leave(bob);
        expect(create).not.toHaveBeenCalled();
      });

      it('should not record anything for an unknown room', async () => {
        await leave(alice, 'morpion_99');
        expect(create).not.toHaveBeenCalled();
      });

      it('should cope with an opponent who is already gone', async () => {
        const { server: lonelyServer } = mockServer([alice]);
        await service.handleGameEvent(alice, lonelyServer, {
          roomName: ROOM,
          eventType: 'leave',
        });
        expect(bob.emit).not.toHaveBeenCalled();
        expect(create).toHaveBeenCalledTimes(1);
      });
    });

    describe('reload', () => {
      const reload = (socket: typeof alice, roomName = ROOM) =>
        service.handleGameEvent(socket, server, {
          roomName,
          eventType: 'reload',
        });

      it('should wait for the second player', async () => {
        await reload(alice);
        expect(roomEmit).toHaveBeenCalledWith('game', {
          eventType: 'reload',
          result: { success: true, ready: false, requestedBy: ['Alice'] },
        });
      });

      it('should start a new game when both players agree', async () => {
        await play(alice, 'c11');
        await reload(alice);
        await reload(bob);

        expect(roomEmit).toHaveBeenLastCalledWith('game', {
          eventType: 'reload',
          result: expect.objectContaining({ ready: true, turn: 'Alice' }),
        });
        expect(service.getGameData(ROOM, 'Alice').cells['c11']).toBe(false);
      });

      it('should report an unknown room to the player', async () => {
        await reload(alice, 'morpion_99');
        expect(alice.emit).toHaveBeenCalledWith('game', {
          eventType: 'reload',
          error: 'Partie introuvable',
        });
      });
    });
  });
});
