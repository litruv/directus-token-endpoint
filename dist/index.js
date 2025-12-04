const crypto = require('node:crypto')

const DEFAULT_REFRESH_TTL_MS = 1000 * 60 * 60 * 24 * 30

const unitToMs = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000
}

/**
 * Parse a Directus duration string (eg `30m`, `1h`, or raw milliseconds) into milliseconds.
 *
 * @param {string|number|undefined} value
 */
function parseDurationToMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  if (typeof value === 'string') {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) {
      return numeric
    }

    const match = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|m|h|d|w)$/i)
    if (match) {
      const amount = Number(match[1])
      const unit = match[2].toLowerCase()
      if (Number.isFinite(amount) && unitToMs[unit]) {
        return amount * unitToMs[unit]
      }
    }
  }

  return DEFAULT_REFRESH_TTL_MS
}

/**
 * Desktop session endpoint entrypoint mounted under `/auth`.
 *
 * @type {import('@directus/types').EndpointConfig}
 */
module.exports = {
  id: 'auth',
  handler: (router, { services, getSchema, env, database }) => {
    const { AuthenticationService } = services

    /**
     * Mint a desktop session for the currently authenticated user.
     *
     * @param {import('express').Request} req
     * @param {import('express').Response} res
     * @param {import('express').NextFunction} next
     */
    router.post('/mintsession', async (req, res, next) => {
      try {
        const accountability = req.accountability
        if (!accountability?.user) {
          return res.status(403).json({
            errors: [
              {
                message: 'You must be authenticated to mint desktop sessions.',
                extensions: { code: 'FORBIDDEN' }
              }
            ]
          })
        }

        const schema = await getSchema()
        const authenticationService = new AuthenticationService({ schema, accountability })

        const refreshTokenSeed = crypto.randomBytes(48).toString('base64url')
        const refreshTtl = parseDurationToMs(env?.['REFRESH_TOKEN_TTL'])
        const refreshExpiresAt = new Date(Date.now() + refreshTtl)

        const sessionRecord = {
          token: refreshTokenSeed,
          user: accountability.user,
          expires: refreshExpiresAt,
          ip: req.ip || null,
          user_agent: (req.headers['user-agent'] || 'desktop-exchange').slice(0, 1024),
          origin: req.headers.origin || req.headers.host || null
        }

        await database('directus_sessions').insert(sessionRecord)

        const tokenMeta = {
          ip: req.ip,
          userAgent: req.headers['user-agent'] || 'desktop-exchange',
          origin: req.headers.origin || req.headers.host || '',
          device: 'desktop-exchange'
        }

        let tokens
        try {
          tokens = await authenticationService.refresh(refreshTokenSeed, tokenMeta)
        } catch (refreshError) {
          await database('directus_sessions').where({ token: refreshTokenSeed }).del()
          throw refreshError
        }

        const accessToken = tokens?.access_token || tokens?.accessToken || null
        const refreshToken = tokens?.refresh_token || tokens?.refreshToken || null
        const expiresIn = tokens?.expires_in ?? tokens?.expires ?? null

        if (!accessToken || !refreshToken) {
          return res.status(500).json({
            errors: [
              {
                message: 'Failed to mint desktop session tokens.',
                extensions: { code: 'INTERNAL_SERVER_ERROR' }
              }
            ]
          })
        }

        res.json({
          data: {
            accessToken,
            refreshToken,
            expiresIn,
            issuedAt: new Date().toISOString()
          }
        })
      } catch (error) {
        next(error)
      }
    })
  }
}
