import type { Paginated } from '@zawyehtoo/shared';

export const pageArgs = ({ page, pageSize }: { page: number; pageSize: number }) => ({
  skip: (page - 1) * pageSize,
  take: pageSize,
});

export const paginated = <T>(
  data: T[],
  total: number,
  { page, pageSize }: { page: number; pageSize: number },
): Paginated<T> => ({ data, page, pageSize, total });
