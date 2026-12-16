import * as client from 'openid-client'

const googleIssuer = new URL('https://accounts.google.com')

export interface LoginChallenge {
  state: string
  nonce: string
  codeVerifier: string
}

export interface GoogleIdentity {
  sub: string
  email: string
  emailVerified: boolean
  name: string
}

// A narrow seam over the OpenID Connect library, so the rest of the app and its tests never touch Google.
export interface GoogleAuth {
  start(): Promise<{ url: string; challenge: LoginChallenge }>
  finish(callbackUrl: URL, challenge: LoginChallenge): Promise<GoogleIdentity>
}

export function createGoogleAuth(options: { clientId: string; clientSecret: string; redirectUri: string }): GoogleAuth {
  let configuration: Promise<client.Configuration> | undefined
  const discover = () => {
    configuration ??= client.discovery(googleIssuer, options.clientId, options.clientSecret).catch((error: unknown) => {
      configuration = undefined
      throw error
    })
    return configuration
  }

  return {
    async start() {
      const config = await discover()
      const challenge = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        codeVerifier: client.randomPKCECodeVerifier(),
      }
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: options.redirectUri,
        scope: 'openid email profile',
        code_challenge: await client.calculatePKCECodeChallenge(challenge.codeVerifier),
        code_challenge_method: 'S256',
        state: challenge.state,
        nonce: challenge.nonce,
      })
      return { url: url.href, challenge }
    },

    async finish(callbackUrl, challenge) {
      const config = await discover()
      const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: challenge.codeVerifier,
        expectedState: challenge.state,
        expectedNonce: challenge.nonce,
        idTokenExpected: true,
      })
      const claims = tokens.claims()
      if (!claims || typeof claims.email !== 'string') throw new Error('The ID token has no email address.')
      return {
        sub: claims.sub,
        email: claims.email,
        emailVerified: claims.email_verified === true,
        name: typeof claims.name === 'string' && claims.name ? claims.name : claims.email,
      }
    },
  }
}
