import { BadRequestException, Logger } from '@nestjs/common';
import { Request } from 'express';
import { avatarMulterConfig } from '../../multer.config';
import { castNumParam } from '../castNumParam';
import { editAvatarFileName } from '../fileUpload';

const NOW = 1_700_000_000_000;

describe('castNumParam', () => {
  it.each([
    ['12', 12],
    [7, 7],
  ])('should cast %p to a number', (value, expected) => {
    expect(castNumParam('id', value)).toBe(expected);
  });

  it('should reject a value that is not a number', () => {
    expect(() => castNumParam('id', 'abc')).toThrow(
      new BadRequestException('Le paramètre "id" doit être un nombre'),
    );
  });
});

describe('editAvatarFileName', () => {
  const callback = jest.fn();

  beforeEach(() => {
    callback.mockReset();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  const name = (path: string, method: string, request: object) =>
    editAvatarFileName(
      { route: { path, stack: [{ method }] }, ...request } as Request,
      { originalname: 'my-picture.png' } as Express.Multer.File,
      callback,
    );

  it('should name the file after the user id on update', () => {
    name('/users/me', 'put', { user: { id: 12 } });
    expect(callback).toHaveBeenCalledWith(null, `user_12_${NOW}.png`);
  });

  it.each([
    { reason: 'has no usable id', user: { id: 0 } },
    { reason: 'has an invalid id', user: { id: 'abc' } },
    { reason: 'is missing', user: undefined },
  ])('should reject the update when the user $reason', ({ user }) => {
    name('/users/me', 'put', { user });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(expect.any(Error), '');
  });

  it('should name the file after the pseudo on registration', () => {
    name('/auth/register', 'post', { body: { pseudo: 'John Doe' } });
    expect(callback).toHaveBeenCalledWith(null, `John_Doe_${NOW}.png`);
  });

  it('should never let a pseudo choose another folder', () => {
    name('/auth/register', 'post', { body: { pseudo: '../../etc' } });
    const [, fileName] = callback.mock.calls[0];
    expect(fileName).not.toMatch(/[/\\]/);
  });

  it('should limit the avatar size to 8 MB', () => {
    expect(avatarMulterConfig.limits.fileSize).toBe(8_000_000);
  });
});
