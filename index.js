require('dotenv').config();
const { 
    Client, 
    GatewayIntentBits, 
    Partials, 
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle, 
    EmbedBuilder,
    ActivityType, 
    REST,
    Routes,
    SlashCommandBuilder
} = require('discord.js');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers, 
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.DirectMessageTyping,
        GatewayIntentBits.MessageContent
    ],
    partials: [
        Partials.Channel, 
        Partials.Message, 
        Partials.User,
        Partials.GuildMember
    ]
});

const TOKEN = process.env.DISCORD_TOKEN;
const OWNER_ID = process.env.OWNER_ID;
const WELCOME_CHANNEL_ID = process.env.WELCOME_CHANNEL_ID;
const WORK_STATUS_CHANNEL_ID = process.env.WORK_STATUS_CHANNEL_ID;
const SHOP_STATUS_CHANNEL_ID = process.env.SHOP_STATUS_CHANNEL_ID;
const BANNER_IMAGE_URL = process.env.BANNER_IMAGE_URL || '';

const activeSessions = new Map();
let lastInquiredUserId = null;
const guildInvites = new Map();
const workStatuses = new Map();

let shopState = {
    isOpen: true,
    statusText: '🟢 영업 중',
    color: 0x2ECC71,
    period: null,
    reason: '정상 영업 중',
    resumeDate: null
};

let autoResumeTimer = null;

const CATEGORY_CONFIG = {
    'faction': { label: '🛡️ 팩션관련', color: 0x0055FF, style: ButtonStyle.Primary },  
    'as': { label: '🔧 A/S문의', color: 0xFF0000, style: ButtonStyle.Danger },       
    'modeling': { label: '🚘 차량제작', color: 0x2ECC71, style: ButtonStyle.Success } 
};

const WORK_STATES = {
    'waiting': { name: '📝 작업 대기 중', color: 0x95A5A6 },
    'modeling': { name: '💻 차량 모델링 제작 중', color: 0x3498DB },
    'led': { name: '💡 LED 커스텀 적용 중', color: 0x2ECC71 },
    'test': { name: '🔍 최종 검수 및 테스트', color: 0xF1C40F },
    'done': { name: '✨ 작업 완료 및 출고 대기', color: 0x9B59B6 }
};

client.once('ready', async () => {
    console.log(`🤖 Stinger Shop 통합 봇 실행 완료: ${client.user.tag}`);

    client.user.setPresence({
        activities: [{ 
            name: '문의접수는 봇에게 DM으로 해주세요!', 
            type: ActivityType.Playing 
        }],
        status: 'online', 
    });

    // 🌟 슬래시 명령어 목록 (/작업등록, /작업삭제, /영업상태, /영업재개)
    const commands = [
        new SlashCommandBuilder()
            .setName('작업등록')
            .setDescription('[관리자 전용] 새로운 차량 작업 현황을 등록하거나 상태를 갱신합니다.')
            .addUserOption(option => option.setName('고객').setDescription('작업을 맡긴 고객').setRequired(true))
            .addStringOption(option => option.setName('차량명').setDescription('제작할 차량 모델명 (예: 아반떼 N)').setRequired(true))
            .addStringOption(option => 
                option.setName('상태')
                      .setDescription('현재 작업 단계')
                      .setRequired(true)
                      .addChoices(
                          { name: '📝 작업 대기 중', value: 'waiting' },
                          { name: '💻 차량 모델링 제작 중', value: 'modeling' },
                          { name: '💡 LED 커스텀 적용 중', value: 'led' },
                          { name: '🔍 최종 검수 및 테스트', value: 'test' },
                          { name: '✨ 작업 완료 및 출고 대기', value: 'done' }
                      )
            )
            .addStringOption(option => option.setName('메모').setDescription('특이사항 또는 작업 요청사항 (선택사항)').setRequired(false)),

        new SlashCommandBuilder()
            .setName('작업삭제')
            .setDescription('[관리자 전용] 완료되었거나 취소된 작업을 현황판에서 제거합니다.')
            .addUserOption(option => option.setName('고객').setDescription('현황에서 삭제할 고객').setRequired(true)),

        new SlashCommandBuilder()
            .setName('영업상태')
            .setDescription('[관리자 전용] 샵의 영업 및 상담 상태를 변경합니다.')
            .addStringOption(option => 
                option.setName('상태')
                      .setDescription('상태 선택')
                      .setRequired(true)
                      .addChoices(
                          { name: '🟡 영업중단', value: 'paused' },
                          { name: '🔴 영업마감', value: 'closed' }
                      )
            )
            .addStringOption(option => 
                option.setName('기간')
                      .setDescription('휴무 기간 (숫자만 입력, 최대 365일 / 빈칸 가능)')
                      .setRequired(false)
            )
            .addStringOption(option => 
                option.setName('사유')
                      .setDescription('영업 중단/마감 사유 (선택사항)')
                      .setRequired(false)
            ),

        new SlashCommandBuilder()
            .setName('영업재개')
            .setDescription('[관리자 전용] 즉시 영업 상태를 [영업 중]으로 변경합니다.')
    ].map(command => command.toJSON());

    const rest = new REST({ version: '10' }).setToken(TOKEN);
    try {
        for (const [guildId] of client.guilds.cache) {
            await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body: commands });
        }
        console.log('✅ 슬래시 명령어 등록 완료!');
    } catch (error) {
        console.error('슬래시 명령어 등록 실패:', error);
    }

    for (const [guildId, guild] of client.guilds.cache) {
        try {
            const firstInvites = await guild.invites.fetch();
            guildInvites.set(guildId, new Map(firstInvites.map((invite) => [invite.code, invite.uses])));
        } catch (err) {}
    }

    for (const [guildId, guild] of client.guilds.cache) {
        await updateShopStatusBoard(guild);
    }
});

client.on('inviteCreate', async (invite) => {
    const invites = guildInvites.get(invite.guild.id) || new Map();
    invites.set(invite.code, invite.uses);
    guildInvites.set(invite.guild.id, invites);
});
client.on('inviteDelete', async (invite) => {
    const invites = guildInvites.get(invite.guild.id);
    if (invites) invites.delete(invite.code);
});

// ================= [입/퇴장 이벤트] =================
client.on('guildMemberAdd', async (member) => {
    if (!WELCOME_CHANNEL_ID || WELCOME_CHANNEL_ID.includes('채널ID')) return;
    const channel = member.guild.channels.cache.get(WELCOME_CHANNEL_ID);
    if (!channel) return;

    let inviterInfo = '알 수 없음';
    try {
        const cachedInvites = guildInvites.get(member.guild.id);
        const newInvites = await member.guild.invites.fetch();
        const usedInvite = newInvites.find(inv => cachedInvites && cachedInvites.get(inv.code) < inv.uses);
        if (usedInvite && usedInvite.inviter) {
            inviterInfo = `${usedInvite.inviter.tag} [\`${usedInvite.inviter.id}\`] | 총 초대: ${usedInvite.uses}회`;
        }
        guildInvites.set(member.guild.id, new Map(newInvites.map((invite) => [invite.code, invite.uses])));
    } catch (e) {}

    const welcomeEmbed = new EmbedBuilder()
        .setTitle('✨ 새로운 멤버 입장')
        .addFields(
            { name: '👤 유저 닉네임', value: member.user.tag, inline: false },
            { name: '🆔 사용자 ID', value: `\`${member.id}\``, inline: false },
            { name: '🎟️ 초대자 정보', value: inviterInfo, inline: false }
        )
        .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
        .setColor(0x2ECC71);

    if (BANNER_IMAGE_URL) welcomeEmbed.setImage(BANNER_IMAGE_URL);
    await channel.send({ content: '어서오세요, Stinger Shop에 오신 걸 환영합니다!', embeds: [welcomeEmbed] });
});

client.on('guildMemberRemove', async (member) => {
    if (!WELCOME_CHANNEL_ID || WELCOME_CHANNEL_ID.includes('채널ID')) return;
    const channel = member.guild.channels.cache.get(WELCOME_CHANNEL_ID);
    if (!channel) return;

    const leaveEmbed = new EmbedBuilder()
        .setTitle('👋 멤버 퇴장')
        .addFields(
            { name: '👤 유저 닉네임', value: member.user.tag, inline: false },
            { name: '🆔 사용자 ID', value: `\`${member.id}\``, inline: false }
        )
        .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
        .setColor(0xFF0000);

    if (BANNER_IMAGE_URL) leaveEmbed.setImage(BANNER_IMAGE_URL);
    await channel.send({ content: '안녕히가세요, Stinger Shop를 이용해주셔서 감사합니다!', embeds: [leaveEmbed] });
});

// ================= [영업 상태 임베드 채널 업데이트 함수] =================
async function updateShopStatusBoard(guild) {
    if (!SHOP_STATUS_CHANNEL_ID || SHOP_STATUS_CHANNEL_ID.includes('채널ID')) return;
    const channel = guild.channels.cache.get(SHOP_STATUS_CHANNEL_ID);
    if (!channel) return;

    const messages = await channel.messages.fetch({ limit: 10 });
    let statusMessage = messages.find(m => m.author.id === client.user.id && m.embeds.length > 0 && m.embeds[0].title?.includes('Stinger Shop 영업 상태'));

    const embed = new EmbedBuilder()
        .setTitle('🏢 Stinger Shop 실시간 영업 상태')
        .addFields(
            { name: '현재 상태', value: `**${shopState.statusText}**`, inline: false },
            { name: '중단/마감 사유', value: `\`${shopState.reason}\``, inline: false },
            { name: '예상 복구 일정', value: shopState.resumeDate ? `\`${shopState.resumeDate}\` 이후 영업 재개 예정` : '`기한 미정 (추후 공지)`', inline: false }
        )
        .setColor(shopState.color)
        .setTimestamp();

    if (BANNER_IMAGE_URL) embed.setImage(BANNER_IMAGE_URL);

    if (statusMessage) {
        await statusMessage.edit({ embeds: [embed] });
    } else {
        await channel.send({ embeds: [embed] });
    }
}

// ================= [작업 현황판 업데이트 함수] =================
async function updateWorkStatusBoard(guild) {
    if (!WORK_STATUS_CHANNEL_ID || WORK_STATUS_CHANNEL_ID.includes('채널ID')) return;
    const boardChannel = guild.channels.cache.get(WORK_STATUS_CHANNEL_ID);
    if (!boardChannel) return;

    const messages = await boardChannel.messages.fetch({ limit: 10 });
    let boardMessage = messages.find(m => m.author.id === client.user.id && m.embeds.length > 0 && m.embeds[0].title?.includes('Stinger Shop 실시간 작업 현황'));

    const boardEmbed = new EmbedBuilder()
        .setTitle('🚗 Stinger Shop 실시간 작업 현황판')
        .setDescription('현재 진행 중인 차량 모델링 및 LED 커스텀 작업 목록입니다.')
        .setColor(0x3498DB)
        .setTimestamp();

    if (workStatuses.size === 0) {
        boardEmbed.addFields({ name: '현재 진행 중인 작업', value: '등록된 작업이 없습니다.', inline: false });
    } else {
        for (const [targetUserId, data] of workStatuses.entries()) {
            const stateInfo = WORK_STATES[data.status] || WORK_STATES['waiting'];
            boardEmbed.addFields({
                name: `👤 고객: <@${targetUserId}> | 🚗 차량: ${data.carName}`,
                value: `진행 상태: **${stateInfo.name}**\n💬 메모: \`${data.memo}\``,
                inline: false
            });
        }
    }

    if (BANNER_IMAGE_URL) boardEmbed.setImage(BANNER_IMAGE_URL);

    if (boardMessage) {
        await boardMessage.edit({ embeds: [boardEmbed] });
    } else {
        await boardChannel.send({ embeds: [boardEmbed] });
    }
}

// ================= [인터랙션 및 명령어 처리] =================
client.on('interactionCreate', async (interaction) => {
    if (interaction.isChatInputCommand()) {
        // 🔒 모든 슬래시 명령어 공통 OWNER_ID 관리자 권한 검사
        if (interaction.user.id !== OWNER_ID) {
            return await interaction.reply({ content: '❌ 관리자만 사용할 수 있는 명령어입니다.', ephemeral: true });
        }

        const { commandName } = interaction;

        if (commandName === '작업등록') {
            const targetUser = interaction.options.getUser('고객');
            const statusKey = interaction.options.getString('상태');
            const carName = interaction.options.getString('차량명');
            const memo = interaction.options.getString('메모') || '요청사항 없음';

            workStatuses.set(targetUser.id, { carName, status: statusKey, memo });
            await updateWorkStatusBoard(interaction.guild);

            await interaction.reply({ 
                content: `✅ 작업 현황이 등록/갱신되었습니다!\n- 고객: <@${targetUser.id}>\n- 차량: ${carName}\n- 상태: **${WORK_STATES[statusKey].name}**`, 
                ephemeral: true 
            });
        }

        if (commandName === '작업삭제') {
            const targetUser = interaction.options.getUser('고객');
            if (!workStatuses.has(targetUser.id)) {
                return await interaction.reply({ content: '⚠️ 해당 고객의 등록된 작업 현황이 없습니다.', ephemeral: true });
            }

            workStatuses.delete(targetUser.id);
            await updateWorkStatusBoard(interaction.guild);

            await interaction.reply({ content: `🗑️ <@${targetUser.id}>님의 작업 현황을 제거했습니다.`, ephemeral: true });
        }

        if (commandName === '영업상태') {
            const statusChoice = interaction.options.getString('상태');
            const rawPeriod = interaction.options.getString('기간'); 
            const reasonInput = interaction.options.getString('사유');

            let days = null;
            if (rawPeriod) {
                const parsed = parseInt(rawPeriod, 10);
                if (!isNaN(parsed) && parsed > 0) {
                    days = Math.min(parsed, 365);
                }
            }

            if (autoResumeTimer) {
                clearTimeout(autoResumeTimer);
                autoResumeTimer = null;
            }

            if (statusChoice === 'paused') {
                shopState = {
                    isOpen: false,
                    statusText: '🟡 영업중단',
                    color: 0xF1C40F,
                    period: days,
                    reason: reasonInput || '사유가 입력되지 않았습니다.',
                    resumeDate: days ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toLocaleString('ko-KR') : null
                };
            } else if (statusChoice === 'closed') {
                shopState = {
                    isOpen: false,
                    statusText: '🔴 영업마감',
                    color: 0xFF0000,
                    period: days,
                    reason: reasonInput || '사유가 입력되지 않았습니다.',
                    resumeDate: days ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toLocaleString('ko-KR') : null
                };
            }

            if (days) {
                const durationMs = days * 24 * 60 * 60 * 1000;
                autoResumeTimer = setTimeout(async () => {
                    shopState = {
                        isOpen: true,
                        statusText: '🟢 영업 중',
                        color: 0x2ECC71,
                        period: null,
                        reason: '정상 영업 중',
                        resumeDate: null
                    };
                    await updateShopStatusBoard(interaction.guild);
                    console.log('⏰ 설정된 기간이 지나 영업 상태가 자동으로 [영업 중]으로 복구되었습니다.');
                }, durationMs);
            }

            await updateShopStatusBoard(interaction.guild);

            const periodMsg = days ? ` (설정 기간: ${days}일 후 자동 복구)` : ' (기한 미정)';
            await interaction.reply({ content: `📢 샵 영업 상태가 **[${shopState.statusText}]**(으)로 변경되었습니다.${periodMsg}\n- 사유: ${shopState.reason}`, ephemeral: true });
        }

        // 🌟 /영업재개 명령어 처리 로직
        if (commandName === '영업재개') {
            if (autoResumeTimer) {
                clearTimeout(autoResumeTimer);
                autoResumeTimer = null;
            }

            shopState = {
                isOpen: true,
                statusText: '🟢 영업 중',
                color: 0x2ECC71,
                period: null,
                reason: '정상 영업 중',
                resumeDate: null
            };

            await updateShopStatusBoard(interaction.guild);

            await interaction.reply({ 
                content: '🟢 영업 상태가 즉시 **[영업 중]**으로 변경되었습니다!', 
                ephemeral: true 
            });
        }
        return;
    }

    if (!interaction.isButton()) return;
    const customId = interaction.customId;
    if (CATEGORY_CONFIG[customId]) {
        const selected = CATEGORY_CONFIG[customId];
        activeSessions.set(interaction.user.id, {
            category: customId,
            label: selected.label,
            color: selected.color
        });

        const startEmbed = new EmbedBuilder()
            .setTitle(`✅ [${selected.label}] 주제가 선택되었습니다.`)
            .setDescription('이제 봇에게 차량 모델링 관련 문의 내용을 자유롭게 남겨주세요!\n담당자에게 바로 전달됩니다.')
            .setColor(selected.color);

        await interaction.update({ embeds: [startEmbed], components: [] });
    }
});

// ================= [DM 중계 로직] =================
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    if (!message.guild) {
        const userId = message.author.id;

        if (userId === OWNER_ID) {
            let targetUserId = null;
            if (message.reference) {
                try {
                    const repliedMessage = await message.channel.messages.fetch(message.reference.messageId);
                    if (repliedMessage.embeds.length > 0) {
                        const idField = repliedMessage.embeds[0].fields.find(f => f.name === '문의자 ID');
                        if (idField) targetUserId = idField.value.replace(/`/g, '');
                    }
                } catch (e) {}
            }
            if (!targetUserId) targetUserId = lastInquiredUserId;
            if (!targetUserId) return message.reply('⚠️ 답변할 대상(문의자)을 찾지 못했습니다.');

            try {
                const targetUser = await client.users.fetch(targetUserId);
                const session = activeSessions.get(targetUserId);
                const replyEmbed = new EmbedBuilder()
                    .setTitle(`🛠️ [샵 담당자 답변 - ${session ? session.label : '일반'}]`)
                    .setDescription(message.content)
                    .setColor(session ? session.color : 0x00FF00)
                    .setTimestamp();

                await targetUser.send({ embeds: [replyEmbed] });
                await message.react('✅');
            } catch (error) {
                await message.reply('❌ 메시지 전달 실패.');
            }
            return;
        }

        if (!shopState.isOpen && !activeSessions.has(userId)) {
            const closedEmbed = new EmbedBuilder()
                .setTitle(`📢 [Stinger Shop - ${shopState.statusText}]`)
                .setDescription(`현재 샵 영업 상태는 **${shopState.statusText}**입니다.\n- 사유: \`${shopState.reason}\`\n\n봇의 개인 메시지를 통해 문의주세요!`)
                .setColor(shopState.color);
            return await message.channel.send({ embeds: [closedEmbed] });
        }

        if (!activeSessions.has(userId)) {
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('faction').setLabel(CATEGORY_CONFIG.faction.label).setStyle(CATEGORY_CONFIG.faction.style),
                new ButtonBuilder().setCustomId('as').setLabel(CATEGORY_CONFIG.as.label).setStyle(CATEGORY_CONFIG.as.style),
                new ButtonBuilder().setCustomId('modeling').setLabel(CATEGORY_CONFIG.modeling.label).setStyle(CATEGORY_CONFIG.modeling.style)
            );
            const selectEmbed = new EmbedBuilder()
                .setTitle('[시스템 응답]')
                .setDescription('희망하는 차량 개발 주제를 선택해주세요.')
                .setColor(0x2B2D31);

            return await message.channel.send({ embeds: [selectEmbed], components: [row] });
        }

        const session = activeSessions.get(userId);
        try {
            const owner = await client.users.fetch(OWNER_ID);
            const forwardEmbed = new EmbedBuilder()
                .setTitle(`📥 [새 문의 접수 - ${session.label}]`)
                .setDescription(message.content)
                .addFields(
                    { name: '문의자', value: `${message.author.tag} (<@${userId}>)`, inline: true },
                    { name: '문의자 ID', value: `\`${userId}\``, inline: true }
                )
                .setColor(session.color)
                .setTimestamp();

            if (message.attachments.size > 0) forwardEmbed.setImage(message.attachments.first().url);

            await owner.send({ embeds: [forwardEmbed] });
            lastInquiredUserId = userId;
            await message.react('✅'); 
        } catch (error) {
            await message.reply('⚠️ 소유자에게 메시지를 전달하지 못했습니다.');
        }
    }
});

client.login(TOKEN);