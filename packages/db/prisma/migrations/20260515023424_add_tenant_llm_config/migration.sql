-- CreateTable
CREATE TABLE "tenant_llm_configs" (
    "tenantId" TEXT NOT NULL,
    "llmProvider" TEXT NOT NULL DEFAULT 'openai-compatible',
    "llmBaseUrl" TEXT,
    "llmApiKey" TEXT,
    "llmModel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_llm_configs_pkey" PRIMARY KEY ("tenantId")
);

-- AddForeignKey
ALTER TABLE "tenant_llm_configs" ADD CONSTRAINT "tenant_llm_configs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
