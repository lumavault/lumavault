// Package api builds the clients for the RPCs the downloader calls on apps/api. Every call is
// signed with a downloader API key, which the API accepts only on these RPCs.
package api

import (
	"context"
	"strings"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"

	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/cinema/v1/cinemav1connect"
	"github.com/lumavault/lumavault/services/downloader/gen/go/lumavault/iam/v1/iamv1connect"
	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// New returns a client for the Cinema sources RPCs on the API at baseURL.
func New(httpClient connecthttp.HTTPClient, baseURL, apiKey string) cinemav1connect.CinemaSourcesServiceClient {
	return cinemav1connect.NewCinemaSourcesServiceClient(newClient(httpClient, baseURL, apiKey))
}

// NewCinema returns a client for the Cinema library RPCs, which attach subtitle tracks.
func NewCinema(httpClient connecthttp.HTTPClient, baseURL, apiKey string) cinemav1connect.CinemaServiceClient {
	return cinemav1connect.NewCinemaServiceClient(newClient(httpClient, baseURL, apiKey))
}

// NewIAM returns a client for the IAM RPCs, which reserve shared-library uploads.
func NewIAM(httpClient connecthttp.HTTPClient, baseURL, apiKey string) iamv1connect.IamServiceClient {
	return iamv1connect.NewIamServiceClient(newClient(httpClient, baseURL, apiKey))
}

func newClient(httpClient connecthttp.HTTPClient, baseURL, apiKey string) *connect.Client {
	transport := connecthttp.NewTransport(httpClient, strings.TrimSuffix(baseURL, "/")+constants.RPCPrefix)
	return connect.NewClient(transport, withAPIKey(apiKey))
}

func withAPIKey(apiKey string) connect.ClientInterceptor {
	return func(next connect.ClientFunc) connect.ClientFunc {
		return func(ctx context.Context, spec connect.Spec) (connect.ClientStream, error) {
			if info, ok := connect.CallInfoForClientContext(ctx); ok {
				info.RequestHeader().Set(constants.APIKeyHeader, apiKey)
			}
			return next(ctx, spec)
		}
	}
}
