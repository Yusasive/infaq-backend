export interface PaginationParams {
  page: number;
  limit: number;
}

export interface PaginatedResult<T> {
  __envelope__: true;
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export function paginate(page: number, limit: number): { skip: number; take: number } {
  const safePage = Math.max(1, Number.isFinite(page) ? page : 1);
  const safeLimit = Math.min(Math.max(1, Number.isFinite(limit) ? limit : 20), 100);
  return {
    skip: (safePage - 1) * safeLimit,
    take: safeLimit,
  };
}

export function buildPaginatedResponse<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
): PaginatedResult<T> {
  return {
    __envelope__: true,
    data,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}
