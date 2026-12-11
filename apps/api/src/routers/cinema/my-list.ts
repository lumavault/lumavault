import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ApiModule } from '#/server/modules.js'

function notImplemented(rpc: string): never {
  throw new ConnectError(`${rpc} is not implemented`, Code.Unimplemented)
}

export const module: ApiModule = {
  name: 'cinema-my-list',
  rpc(router) {
    router.rpc(CinemaService.method.addToMyList, () =>
      notImplemented('AddToMyList'),
    )
    router.rpc(CinemaService.method.removeFromMyList, () =>
      notImplemented('RemoveFromMyList'),
    )
    router.rpc(CinemaService.method.listMyList, () =>
      notImplemented('ListMyList'),
    )
    router.rpc(CinemaService.method.getMyListIds, () =>
      notImplemented('GetMyListIds'),
    )
  },
}
