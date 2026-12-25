package io.github.nuttakulsv.mophid;

import java.util.List;

/**
 * A health worker. Text that the ministry leaves out is empty, never null.
 *
 * @param hashCid the citizen ID, hashed by the ministry
 * @param organizations someone can work at more than one place
 */
public record Provider(String accountId, String providerId, String hashCid, String titleTh, String nameTh, String nameEn,
        String firstnameTh, String lastnameTh, String firstnameEn, String lastnameEn, List<Organization> organizations) {

    /**
     * A workplace.
     *
     * @param hcode the five digit code of the hospital or health office
     * @param licenseExpires as sent by the ministry
     * @param positionType only with Extra.POSITION_TYPE
     * @param hrAdmin only with Extra.PERMISSIONS
     * @param director only with Extra.PERMISSIONS
     * @param tokens only with Extra.MOPH_TOKENS
     */
    public record Organization(String hcode, String nameTh, String nameEn, String position, String affiliation, String expertise,
            String licenseId, String licenseExpires, String businessId, String taxId, String province, String district, String subDistrict,
            String zipCode, String positionType, boolean hrAdmin, boolean director, Tokens tokens) {}

    /** They open other ministry systems, so treat them like passwords. */
    public record Tokens(String idp, String fdh, String pcu) {
        @Override
        public String toString() {
            return "Tokens[hidden]";
        }
    }
}
