import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createAuthenticatedClient,
  isFinalizedGrant
} from '@interledger/open-payments'
import { config } from '../config.js'

let authenticatedClientPromise

function resolvePrivateKey() {
  const value = config.openPayments.privateKey

  if (value.includes('BEGIN PRIVATE KEY')) {
    return value
  }

  const maybePath = path.isAbsolute(value)
    ? value
    : path.resolve(process.cwd(), value)

  if (!fs.existsSync(maybePath)) {
    throw new Error(`Private key path not found: ${maybePath}`)
  }

  return maybePath
}

async function getClient() {
  if (!authenticatedClientPromise) {
    authenticatedClientPromise = createAuthenticatedClient({
      walletAddressUrl: config.openPayments.clientWalletAddressUrl,
      keyId: config.openPayments.keyId,
      privateKey: resolvePrivateKey()
    })
  }

  return authenticatedClientPromise
}

async function startInteractiveTransfer({
  transferReference,
  amountMinor,
  sendingWalletAddressUrl,
  receivingWalletAddressUrl,
  callbackPath,
  metadataDescription
}) {
  const client = await getClient()

  const sendingWalletAddress = await client.walletAddress.get({
    url: sendingWalletAddressUrl
  })

  const receivingWalletAddress = await client.walletAddress.get({
    url: receivingWalletAddressUrl
  })

  const incomingPaymentGrant = await client.grant.request(
    {
      url: receivingWalletAddress.authServer
    },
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
    throw new Error('Incoming payment grant was not finalized')
  }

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
        value: String(amountMinor)
      },
      metadata: {
        description: metadataDescription || `LastHope transfer #${transferReference}`
      }
    }
  )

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
    throw new Error('Quote grant was not finalized')
  }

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

  const callbackNonce = randomUUID()
  const callbackUrl = `${config.appBaseUrl}${callbackPath}`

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
          uri: callbackUrl,
          nonce: callbackNonce
        }
      }
    }
  )

  if (
    !outgoingPaymentGrant.continue?.uri ||
    !outgoingPaymentGrant.continue?.access_token?.value ||
    !outgoingPaymentGrant.interact?.redirect
  ) {
    throw new Error('Outgoing grant did not return interactive continuation data')
  }

  return {
    sendingWalletAddressUrl,
    receivingWalletAddressUrl,
    callbackNonce,
    approvalUrl: outgoingPaymentGrant.interact.redirect,
    continueUri: outgoingPaymentGrant.continue.uri,
    continueAccessToken: outgoingPaymentGrant.continue.access_token.value,
    incomingPaymentId: incomingPayment.id,
    quoteId: quote.id,
    debitAmount: quote.debitAmount
  }
}

async function finalizeInteractiveTransfer({
  continueUri,
  continueAccessToken,
  interactRef,
  quoteId,
  sendingWalletAddressUrl,
  metadataDescription
}) {
  const client = await getClient()

  const finalizedOutgoingPaymentGrant = await client.grant.continue(
    {
      url: continueUri,
      accessToken: continueAccessToken
    },
    {
      interact_ref: interactRef
    }
  )

  if (!isFinalizedGrant(finalizedOutgoingPaymentGrant)) {
    throw new Error('Outgoing payment grant continuation did not finalize')
  }

  const sendingWalletAddress = await client.walletAddress.get({
    url: sendingWalletAddressUrl
  })

  const outgoingPayment = await client.outgoingPayment.create(
    {
      url: sendingWalletAddress.resourceServer,
      accessToken: finalizedOutgoingPaymentGrant.access_token.value
    },
    {
      walletAddress: sendingWalletAddress.id,
      quoteId,
      metadata: {
        description: metadataDescription || 'LastHope transfer'
      }
    }
  )

  return {
    grant: finalizedOutgoingPaymentGrant,
    outgoingPayment
  }
}

export async function startInteractivePayout({
  payoutRequestId,
  receiverWalletAddressUrl,
  amountMinor
}) {
  return startInteractiveTransfer({
    transferReference: payoutRequestId,
    amountMinor,
    sendingWalletAddressUrl: config.openPayments.treasuryWalletAddressUrl,
    receivingWalletAddressUrl: receiverWalletAddressUrl,
    callbackPath: `/api/interledger/callback/${payoutRequestId}`,
    metadataDescription: `LastHope emergency payout request #${payoutRequestId}`
  })
}

export async function finalizeInteractivePayout({
  continueUri,
  continueAccessToken,
  interactRef,
  quoteId
}) {
  return finalizeInteractiveTransfer({
    continueUri,
    continueAccessToken,
    interactRef,
    quoteId,
    sendingWalletAddressUrl: config.openPayments.treasuryWalletAddressUrl,
    metadataDescription: 'LastHope automated emergency payout'
  })
}

export async function startInteractiveDonation({
  donationId,
  donorWalletAddressUrl,
  amountMinor
}) {
  return startInteractiveTransfer({
    transferReference: donationId,
    amountMinor,
    sendingWalletAddressUrl: donorWalletAddressUrl,
    receivingWalletAddressUrl: config.openPayments.treasuryWalletAddressUrl,
    callbackPath: `/api/interledger/donation-callback/${donationId}`,
    metadataDescription: `LastHope donation #${donationId}`
  })
}

export async function finalizeInteractiveDonation({
  continueUri,
  continueAccessToken,
  interactRef,
  quoteId,
  donorWalletAddressUrl
}) {
  return finalizeInteractiveTransfer({
    continueUri,
    continueAccessToken,
    interactRef,
    quoteId,
    sendingWalletAddressUrl: donorWalletAddressUrl,
    metadataDescription: 'LastHope donation to emergency treasury'
  })
}
