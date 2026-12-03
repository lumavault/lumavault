// Package api builds the client for the Cinema sources RPCs on apps/api.
package api

import (
	"context"
	"strings"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// New returns a client for the API at baseURL that signs every call with the bearer token.
// The token is a Super-Admin session token today and an API key once those exist.
func New(httpClient connecthttp.HTTPClient, baseURL, token string) cinemav1connect.CinemaSourcesServiceClient {
	transport := connecthttp.NewTransport(httpClient, strings.TrimSuffix(baseURL, "/")+constants.RPCPrefix)
	return cinemav1connect.NewCinemaSourcesServiceClient(connect.NewClient(transport, bearer(token)))
}

func bearer(token string) connect.ClientInterceptor {
	return func(next connect.ClientFunc) connect.ClientFunc {
		return func(ctx context.Context, spec connect.Spec) (connect.ClientStream, error) {
			if info, ok := connect.CallInfoForClientContext(ctx); ok {
				info.RequestHeader().Set(constants.AuthorizationHeader, constants.BearerPrefix+token)
			}
			return next(ctx, spec)
		}
	}
}
