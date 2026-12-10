import { Code, ConnectError, type Interceptor } from '@connectrpc/connect'
import { RPC_INTERNAL_MESSAGE, RPC_TIMEOUT_MESSAGE } from '#/constants.js'
import { isQueryCanceled } from '#/db/errors.js'
import { log } from '#/lib/logger.js'

// Codes whose message may carry SQL, stack text, or network details instead of words meant for a caller.
const HIDDEN_CODES = new Set([Code.Internal, Code.Unknown])

/**
 * Logs every unexpected RPC error and sends the caller a generic one instead, so database and
 * network details stay on the server. Deliberate Connect errors with any other code pass unchanged.
 */
export const hideUnexpectedErrors: Interceptor = (next) => async (req) => {
  try {
    return await next(req)
  } catch (err) {
    const connectErr = ConnectError.from(err, Code.Internal)
    if (!HIDDEN_CODES.has(connectErr.code)) {
      throw connectErr
    }
    log().error(
      { err, rpc: `/${req.service.typeName}/${req.method.name}` },
      'rpc failed',
    )
    if (isQueryCanceled(err)) {
      throw new ConnectError(RPC_TIMEOUT_MESSAGE, Code.DeadlineExceeded)
    }
    throw new ConnectError(RPC_INTERNAL_MESSAGE, Code.Internal)
  }
}
