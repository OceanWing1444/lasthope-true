import dotenv from 'dotenv'
import readline from 'node:readline/promises'
import express from 'express'
import { randomUUID } from 'node:crypto'
import {
  createAuthenticatedClient,
  OpenPaymentsClientError,
  isFinalizedGrant
} from '@interledger/open-payments'

dotenv.config()

const PORT = Number(process.env.P2P_CALLBACK_PORT || 3999)
const PRIVATE_KEY = (process.env.OPEN_PAYMENTS_PRIVATE_KEY || '').replace(
  /\\n/g,
  '\n'
)
const KEY_ID = process.env.OPEN_PAYMENTS_KEY_ID || ''
const CLIENT_WALLET_ADDRESS_URL =
  process.env.OPEN_PAYMENTS_CLIENT_WALLET_ADDRESS_URL ||
  'https://ilp.interledger-test.dev/dgnsgr'
const SENDING_WALLET_ADDRESS_URL =
  process.env.P2P_SENDING_WALLET_ADDRESS_URL ||
  process.env.OPEN_PAYMENTS_TREASURY_WALLET_ADDRESS_URL ||
  'https://ilp.interledger-test.dev/dgnsgr'
const RECEIVING_WALLET_ADDRESS_URL =
  process.env.P2P_RECEIVING_WALLET_ADDRESS_URL ||
  'https://ilp.interledger-test.dev/dgnsgr'
const AMOUNT_MINOR = String(process.env.P2P_AMOUNT_MINOR || '1000')

if (!KEY_ID || !PRIVATE_KEY) {
  throw new Error('Missing OPEN_PAYMENTS_KEY_ID or OPEN_PAYMENTS_PRIVATE_KEY in .env')
}

;(async () => {
  const client = await createAuthenticatedClient({
    walletAddressUrl: CLIENT_WALLET_ADDRESS_URL,
    keyId: KEY_ID,
    privateKey: PRIVATE_KEY
  })

  const sendingWalletAddress = await client.walletAddress.get({
    url: SENDING_WALLET_ADDRESS_URL
  })
  const receivingWalletAddress = await client.walletAddress.get({
    url: RECEIVING_WALLET_ADDRESS_URL
  })

  console.log('\nStep 1: got wallet addresses', {
    receivingWalletAddress: receivingWalletAddress.id,
    sendingWalletAddress: sendingWalletAddress.id
  })

  const incomingPaymentGrant = await client.grant.request(
    { url: receivingWalletAddress.authServer },
    {
      access_token: {
        access: [
          {
            type: 'incoming-payment',
            actions: ['read', 'complete', 'create']
          }
        ]
      }
    }
  )

  if (!isFinalizedGrant(incomingPaymentGrant)) {
    throw new Error('Expected finalized incoming payment grant')
  }

  console.log('\nStep 2: got incoming payment grant')

  const incomingPayment = await client.incomingPayment.create(
    {
      url: receivingWalletAddress.resourceServer,
      accessToken: incomingPaymentGrant.access_token.value
    },
    {
      walletAddress: receivingWalletAddress.id,
      incomingAmount: {
        assetCode: receivingWalletAddress.assetCode,
        assetScale: receivingWalletAddress.assetScale,
        value: AMOUNT_MINOR
      },
      metadata: {
        description: 'LastHope P2P example'
      }
    }
  )

  console.log('\nStep 3: created incoming payment', incomingPayment.id)

  const quoteGrant = await client.grant.request(
    {
      url: sendingWalletAddress.authServer
    },
    {
      access_token: {
        access: [
          {
            type: 'quote',
            actions: ['create', 'read']
          }
        ]
      }
    }
  )

  if (!isFinalizedGrant(quoteGrant)) {
    throw new Error('Expected finalized quote grant')
  }

  console.log('\nStep 4: got quote grant')

  const quote = await client.quote.create(
    {
      url: sendingWalletAddress.resourceServer,
      accessToken: quoteGrant.access_token.value
    },
    {
      walletAddress: sendingWalletAddress.id,
      receiver: incomingPayment.id,
      method: 'ilp'
    }
  )

  console.log('\nStep 5: got quote', quote.id)

  const outgoingPaymentGrant = await client.grant.request(
    {
      url: sendingWalletAddress.authServer
    },
    {
      access_token: {
        access: [
          {
            type: 'outgoing-payment',
            actions: ['read', 'create'],
            limits: {
              debitAmount: {
                assetCode: quote.debitAmount.assetCode,
                assetScale: quote.debitAmount.assetScale,
                value: quote.debitAmount.value
              }
            },
            identifier: sendingWalletAddress.id
          }
        ]
      },
      interact: {
        start: ['redirect'],
        finish: {
          method: 'redirect',
          uri: `http://localhost:${PORT}`,
          nonce: randomUUID()
        }
      }
    }
  )

  console.log('\nStep 6: got pending outgoing payment grant')
  console.log('Open this URL and approve:')
  console.log(outgoingPaymentGrant.interact.redirect)

  const interactRef = await getInteractRefFromTempCallbackServer(PORT)

  await readline
    .createInterface({ input: process.stdin, output: process.stdout })
    .question('\nAfter approval, press Enter to continue...')

  let finalizedOutgoingPaymentGrant

  try {
    finalizedOutgoingPaymentGrant = await client.grant.continue(
      {
        url: outgoingPaymentGrant.continue.uri,
        accessToken: outgoingPaymentGrant.continue.access_token.value
      },
      {
        interact_ref: interactRef
      }
    )
  } catch (error) {
    if (error instanceof OpenPaymentsClientError) {
      console.error(
        '\nGrant continuation failed. Ensure the approval URL was accepted and not reused.'
      )
      process.exit(1)
    }

    throw error
  }

  if (!isFinalizedGrant(finalizedOutgoingPaymentGrant)) {
    throw new Error('Expected finalized outgoing payment grant')
  }

  console.log('\nStep 7: grant finalized')

  const outgoingPayment = await client.outgoingPayment.create(
    {
      url: sendingWalletAddress.resourceServer,
      accessToken: finalizedOutgoingPaymentGrant.access_token.value
    },
    {
      walletAddress: sendingWalletAddress.id,
      quoteId: quote.id,
      metadata: {
        description: 'LastHope P2P transfer'
      }
    }
  )

  console.log('\nStep 8: outgoing payment created successfully')
  console.log(outgoingPayment)

  process.exit(0)
})()

function getInteractRefFromTempCallbackServer(port) {
  return new Promise((resolve) => {
    let server
    const app = express()

    app.get('/', (req, res) => {
      const interactRef = req.query.interact_ref

      res.send(`
        <html>
          <body style="font-family: monospace; padding: 2rem; text-align: center;">
            <img src="https://raw.githubusercontent.com/interledger/open-payments/main/docs/public/img/logo.svg" width="280" alt="Open Payments" style="max-width: 100%; margin-bottom: 2rem;" />
            <h1>Grant interaction complete</h1>
            <p>You can now return to the terminal.</p>
          </body>
        </html>
      `)

      server.close()
      resolve(interactRef)
    })

    server = app.listen(port).on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`Port ${port} is already in use. Update P2P_CALLBACK_PORT.`)
        process.exit(1)
      }
    })
  })
}
