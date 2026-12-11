// Must stay the first import: it registers the mocks the modules imported below are bound to.
import { m, WORKSPACE_ID, useDb, resetBillingMocks } from './billing.harness'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe } from '@/ee/lib/billing/stripe'
import { removeTaxId, saveBusinessDetails } from '@/ee/services/billing'

beforeEach(resetBillingMocks)

describe('business details', () => {
    const OLD = { id: 'txi_old', type: 'eu_vat', value: 'FR00000000000', verification: { status: 'verified' } }

    function useCustomer(customer: Record<string, unknown>) {
        useDb({ row: { id: WORKSPACE_ID, stripe_customer_id: 'cus_1' } })
        vi.mocked(stripe.customers.retrieve).mockResolvedValue({ id: 'cus_1', name: 'Acme', address: { country: 'FR' }, tax_ids: { data: [] }, ...customer } as never)
    }

    beforeEach(() => {
        vi.resetAllMocks()
        m.requireWorkspaceId.mockResolvedValue(WORKSPACE_ID)
    })

    it('creates the new number before removing the old one, and names the customer', async () => {
        useCustomer({ tax_ids: { data: [OLD] } })
        vi.mocked(stripe.customers.createTaxId).mockResolvedValue({ id: 'txi_new', type: 'eu_vat', value: 'FR12345678901', verification: { status: 'pending' } } as never)

        await expect(saveBusinessDetails({ name: ' Acme SAS ', type: 'eu_vat', value: '12 345 678 901' })).resolves.toEqual({
            name: 'Acme SAS',
            country: 'FR',
            taxId: { type: 'eu_vat', value: 'FR12345678901', status: 'pending' },
        })
        expect(stripe.customers.retrieve).toHaveBeenCalledWith('cus_1', { expand: ['tax_ids'] })
        expect(stripe.customers.createTaxId).toHaveBeenCalledWith('cus_1', { type: 'eu_vat', value: 'FR12345678901' })
        expect(stripe.customers.deleteTaxId).toHaveBeenCalledWith('cus_1', 'txi_old')
        expect(vi.mocked(stripe.customers.createTaxId).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(stripe.customers.deleteTaxId).mock.invocationCallOrder[0])
        expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { name: 'Acme SAS' })
    })

    it('keeps the number already on file and only renames', async () => {
        useCustomer({ tax_ids: { data: [OLD] } })

        const saved = await saveBusinessDetails({ name: 'Acme', type: 'eu_vat', value: 'FR00000000000' })
        expect(saved.taxId).toEqual({ type: 'eu_vat', value: 'FR00000000000', status: 'verified' })
        expect(stripe.customers.createTaxId).not.toHaveBeenCalled()
        expect(stripe.customers.deleteTaxId).not.toHaveBeenCalled()
        expect(stripe.customers.update).not.toHaveBeenCalled()
    })

    it('words the refusal of an invalid number and leaves the old one in place', async () => {
        useCustomer({ tax_ids: { data: [OLD] } })
        vi.mocked(stripe.customers.createTaxId).mockRejectedValue(Object.assign(new Error('Invalid value for eu_vat.'), { code: 'tax_id_invalid' }))

        await expect(saveBusinessDetails({ name: 'Acme', type: 'eu_vat', value: 'FR1' })).rejects.toThrow('This number is not valid for France.')
        expect(stripe.customers.deleteTaxId).not.toHaveBeenCalled()
    })

    it('refuses a kind of number that does not belong to the billing country', async () => {
        useCustomer({})
        await expect(saveBusinessDetails({ name: 'Acme', type: 'gb_vat', value: 'GB123456789' })).rejects.toThrow('This kind of number does not match your billing country, France.')
        expect(stripe.customers.createTaxId).not.toHaveBeenCalled()
    })

    it('asks for a card first when the customer has no billing address', async () => {
        useCustomer({ address: null })
        await expect(saveBusinessDetails({ name: 'Acme', type: 'eu_vat', value: 'FR12345678901' })).rejects.toThrow('Add a card first')
        expect(stripe.customers.createTaxId).not.toHaveBeenCalled()
    })

    it('refuses a workspace that has no Stripe customer, without creating one', async () => {
        useDb({ row: { id: WORKSPACE_ID, stripe_customer_id: null } })
        await expect(saveBusinessDetails({ name: 'Acme', type: 'eu_vat', value: 'FR12345678901' })).rejects.toThrow('Your workspace has no billing account yet.')
        expect(stripe.customers.create).not.toHaveBeenCalled()
    })

    it('removes every number on file', async () => {
        useCustomer({ tax_ids: { data: [OLD, { ...OLD, id: 'txi_2' }] } })
        await removeTaxId()
        expect(stripe.customers.deleteTaxId).toHaveBeenCalledWith('cus_1', 'txi_old')
        expect(stripe.customers.deleteTaxId).toHaveBeenCalledWith('cus_1', 'txi_2')
    })
})
