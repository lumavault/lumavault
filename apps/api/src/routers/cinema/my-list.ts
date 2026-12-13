import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ApiModule } from '#/server/modules.js'

export const module: ApiModule = {
  name: 'cinema-my-list',
  rpc(router) {
    router.rpc(CinemaService.method.addToMyList, () => {
      throw new ConnectError(
        'AddToMyList is not implemented',
        Code.Unimplemented,
      )
    })
    router.rpc(CinemaService.method.removeFromMyList, () => {
      throw new ConnectError(
        'RemoveFromMyList is not implemented',
        Code.Unimplemented,
      )
    })
    router.rpc(CinemaService.method.listMyList, () => {
      throw new ConnectError(
        'ListMyList is not implemented',
        Code.Unimplemented,
      )
    })
    router.rpc(CinemaService.method.getMyListIds, () => {
      throw new ConnectError(
        'GetMyListIds is not implemented',
        Code.Unimplemented,
      )
    })
  },
}
